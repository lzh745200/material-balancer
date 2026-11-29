import { describe, expect, it } from 'vitest'
import { spawnSync } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const linuxOnly = process.platform === 'linux'
const installScript = path.resolve(process.cwd(), 'build/install.sh')

function makeFakePackage(): string {
  const pkg = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-installer-pkg-'))
  fs.mkdirSync(path.join(pkg, 'resources'), { recursive: true })
  fs.copyFileSync(installScript, path.join(pkg, 'install.sh'))
  fs.writeFileSync(path.join(pkg, 'material-balancer'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  fs.writeFileSync(path.join(pkg, 'resources', 'app.asar'), 'fake-asar')
  fs.writeFileSync(path.join(pkg, 'chrome-sandbox'), 'fake-sandbox', { mode: 0o4755 })
  return pkg
}

describe.skipIf(!linuxOnly)('麒麟一键安装脚本', () => {
  it('在隔离目录完成安装/卸载，且用户级安装不保留 SUID', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-installer-test-'))
    const home = path.join(root, 'home')
    const prefix = path.join(root, '安装 目录')
    fs.mkdirSync(home)
    const pkg = makeFakePackage()
    const env = { ...process.env, HOME: home }

    try {
      const install = spawnSync(
        'bash',
        [path.join(pkg, 'install.sh'), '--prefix', prefix, '--no-desktop', '--skip-runtime-check'],
        { env, encoding: 'utf-8' }
      )
      expect(install.status, install.stderr).toBe(0)
      expect(fs.existsSync(path.join(prefix, 'material-balancer'))).toBe(true)
      expect(fs.statSync(path.join(prefix, 'chrome-sandbox')).mode & 0o7777).toBe(0o755)
      expect(fs.existsSync(path.join(prefix, 'resources', 'app.asar'))).toBe(true)

      const uninstall = spawnSync(
        'bash',
        [path.join(prefix, 'install.sh'), '--uninstall', '--prefix', prefix, '--no-desktop'],
        { env, encoding: 'utf-8' }
      )
      expect(uninstall.status, uninstall.stderr).toBe(0)
      expect(fs.existsSync(prefix)).toBe(false)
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
