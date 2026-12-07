import { describe, expect, it } from 'vitest'
import { spawnSync, type SpawnSyncReturns } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const linuxOnly = process.platform === 'linux'
const installScript = path.resolve(process.cwd(), 'build/install.sh')

function makeFakePackage(extra?: (pkg: string) => void): string {
  const pkg = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-installer-pkg-'))
  fs.mkdirSync(path.join(pkg, 'resources'), { recursive: true })
  fs.copyFileSync(installScript, path.join(pkg, 'install.sh'))
  fs.writeFileSync(path.join(pkg, 'material-balancer'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  fs.writeFileSync(path.join(pkg, 'resources', 'app.asar'), 'fake-asar')
  fs.writeFileSync(path.join(pkg, 'chrome-sandbox'), 'fake-sandbox', { mode: 0o4755 })
  extra?.(pkg)
  return pkg
}

function runInstall(
  script: string,
  args: string[],
  home: string,
  extraEnv: Record<string, string> = {}
): SpawnSyncReturns<string> {
  return spawnSync('bash', [script, ...args], {
    env: { ...process.env, HOME: home, ...extraEnv },
    encoding: 'utf-8'
  })
}

const hasTimeout = spawnSync('bash', ['-c', 'command -v timeout'], { encoding: 'utf-8' }).status === 0

describe.skipIf(!linuxOnly)('麒麟一键安装脚本', () => {
  it('在隔离目录完成安装/卸载，且用户级安装不保留 SUID', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-installer-test-'))
    const home = path.join(root, 'home')
    const prefix = path.join(root, '安装 目录')
    fs.mkdirSync(home)
    const pkg = makeFakePackage()

    try {
      const install = runInstall(
        path.join(pkg, 'install.sh'),
        ['--prefix', prefix, '--no-desktop', '--skip-runtime-check'],
        home
      )
      expect(install.status, install.stderr).toBe(0)
      expect(fs.existsSync(path.join(prefix, 'material-balancer'))).toBe(true)
      expect(fs.statSync(path.join(prefix, 'chrome-sandbox')).mode & 0o7777).toBe(0o755)
      expect(fs.existsSync(path.join(prefix, 'resources', 'app.asar'))).toBe(true)

      const uninstall = runInstall(
        path.join(prefix, 'install.sh'),
        ['--uninstall', '--prefix', prefix, '--no-desktop'],
        home
      )
      expect(uninstall.status, uninstall.stderr).toBe(0)
      expect(fs.existsSync(prefix)).toBe(false)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(pkg, { recursive: true, force: true })
    }
  })

  it('重复安装（升级）覆盖旧目录且不残留备份目录', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-installer-upgrade-'))
    const home = path.join(root, 'home')
    const prefix = path.join(root, 'app')
    fs.mkdirSync(home)
    const pkg = makeFakePackage()

    try {
      const first = runInstall(
        path.join(pkg, 'install.sh'),
        ['--prefix', prefix, '--no-desktop', '--skip-runtime-check'],
        home
      )
      expect(first.status, first.stderr).toBe(0)

      const second = runInstall(
        path.join(pkg, 'install.sh'),
        ['--prefix', prefix, '--no-desktop', '--skip-runtime-check'],
        home
      )
      expect(second.status, second.stderr).toBe(0)
      expect(fs.existsSync(path.join(prefix, 'material-balancer'))).toBe(true)
      // 升级成功后不得留下 .material-balancer.previous.* 备份
      const leftovers = fs
        .readdirSync(root)
        .filter((name) => name.startsWith('.material-balancer.'))
      expect(leftovers).toEqual([])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(pkg, { recursive: true, force: true })
    }
  })

  it('全新安装在切换后失败时清理半成品目录（回归：失败残留不可用安装）', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-installer-rollback-'))
    const home = path.join(root, 'home')
    const prefix = path.join(root, 'app')
    fs.mkdirSync(home)
    // 包内放一个名为 bin 的普通文件：切换完成后 mkdir "$DEST/bin" 必然失败
    const pkg = makeFakePackage((dir) => {
      fs.writeFileSync(path.join(dir, 'bin'), 'not-a-directory')
    })

    try {
      const result = runInstall(
        path.join(pkg, 'install.sh'),
        ['--prefix', prefix, '--no-desktop', '--skip-runtime-check'],
        home
      )
      expect(result.status).not.toBe(0)
      expect(result.stderr).toContain('安装失败')
      // 本次新建的目录必须被清理，不能留下装了一半的应用
      expect(fs.existsSync(prefix)).toBe(false)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(pkg, { recursive: true, force: true })
    }
  })

  it('升级在切换后失败时回滚到安装前的旧版本', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-installer-rollback2-'))
    const home = path.join(root, 'home')
    const prefix = path.join(root, 'app')
    fs.mkdirSync(home)
    const good = makeFakePackage()
    const broken = makeFakePackage((dir) => {
      fs.writeFileSync(path.join(dir, 'bin'), 'not-a-directory')
    })

    try {
      const first = runInstall(
        path.join(good, 'install.sh'),
        ['--prefix', prefix, '--no-desktop', '--skip-runtime-check'],
        home
      )
      expect(first.status, first.stderr).toBe(0)
      fs.writeFileSync(path.join(prefix, 'marker.txt'), 'old-version')

      const second = runInstall(
        path.join(broken, 'install.sh'),
        ['--prefix', prefix, '--no-desktop', '--skip-runtime-check'],
        home
      )
      expect(second.status).not.toBe(0)
      // 旧版本必须原样恢复
      expect(fs.existsSync(path.join(prefix, 'material-balancer'))).toBe(true)
      expect(fs.readFileSync(path.join(prefix, 'marker.txt'), 'utf-8')).toBe('old-version')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(good, { recursive: true, force: true })
      fs.rmSync(broken, { recursive: true, force: true })
    }
  })

  it('启动自检失败时中止安装且不触碰已有版本', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-installer-selftest-'))
    const home = path.join(root, 'home')
    const prefix = path.join(root, 'app')
    fs.mkdirSync(home)
    const good = makeFakePackage()
    // 主程序不输出自检标记 → 自检必然失败
    const silent = makeFakePackage((dir) => {
      fs.writeFileSync(path.join(dir, 'material-balancer'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    })

    try {
      const first = runInstall(
        path.join(good, 'install.sh'),
        ['--prefix', prefix, '--no-desktop', '--skip-runtime-check'],
        home
      )
      expect(first.status, first.stderr).toBe(0)
      fs.writeFileSync(path.join(prefix, 'marker.txt'), 'old-version')

      // 不跳过运行时检查：需要图形会话变量才会真正执行自检
      const second = runInstall(path.join(silent, 'install.sh'), ['--prefix', prefix, '--no-desktop'], home, {
        DISPLAY: ':99'
      })
      // 无论是否真正执行了自检，旧版本都必须保持不变
      expect(fs.existsSync(path.join(prefix, 'marker.txt'))).toBe(true)
      if (hasTimeout) {
        expect(second.status).not.toBe(0)
        expect(second.stderr).toContain('启动自检失败')
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(good, { recursive: true, force: true })
      fs.rmSync(silent, { recursive: true, force: true })
    }
  })

  it('未安装时卸载明确提示且以 0 退出（回归：误报「卸载完成」）', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-installer-none-'))
    const home = path.join(root, 'home')
    fs.mkdirSync(home)
    const pkg = makeFakePackage()

    try {
      const result = runInstall(
        path.join(pkg, 'install.sh'),
        ['uninstall', '--no-desktop', '--skip-runtime-check'],
        home
      )
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('未检测到已安装的程序')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      fs.rmSync(pkg, { recursive: true, force: true })
    }
  })

  it('--help 明确说明不依赖 kylin-installer', () => {
    const result = spawnSync('bash', [installScript, '--help'], { encoding: 'utf-8' })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('kylin-installer')
    expect(result.stdout).toContain('--skip-runtime-check')
  })
})
