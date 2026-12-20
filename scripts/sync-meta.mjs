/**
 * 版本号与测试数单一来源同步 / 校验脚本。
 *
 * 数据来源：
 *   - 版本号：package.json 的 version
 *   - 测试数：vitest JSON 报告（默认 .vitest-report.json，由 npm run meta:sync / meta:check 生成）
 *
 * 用法：
 *   node scripts/sync-meta.mjs           # 同步文档与 PPT 脚本中的版本号、安装包文件名、测试数
 *   node scripts/sync-meta.mjs --check   # 只校验，不写文件；不一致时退出码 1
 *   node scripts/sync-meta.mjs --report=path/to/report.json
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const checkOnly = args.includes('--check')
const reportArg = args.find((a) => a.startsWith('--report='))
const reportPath = reportArg
  ? path.resolve(reportArg.slice('--report='.length))
  : path.join(root, '.vitest-report.json')

const errors = []

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'))
const version = pkg.version
if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`package.json 的 version 非法：${String(version)}`)
  process.exit(1)
}

if (!fs.existsSync(reportPath)) {
  console.error(`缺少 vitest JSON 报告：${reportPath}`)
  console.error('请先运行 npm run meta:sync 或 npm run meta:check')
  process.exit(1)
}
const report = JSON.parse(fs.readFileSync(reportPath, 'utf-8'))
const total = report.numTotalTests
if (!Number.isFinite(total) || total <= 0) {
  console.error('vitest 报告中没有有效的测试总数')
  process.exit(1)
}

const normalized = report.testResults.map((t) => ({
  name: t.name.replace(/\\/g, '/'),
  count: t.assertionResults.length
}))
const countOf = (predicate) =>
  normalized.filter((t) => predicate(t.name)).reduce((acc, t) => acc + t.count, 0)

// 与 PPT 质量保障图表分类一一对应
const counts = [
  countOf((n) => /tests\/(algorithms|worker)\.spec\.ts$/.test(n)),
  countOf((n) => /tests\/io\.spec\.ts$/.test(n)),
  countOf((n) => /tests\/store(-async)?\.spec\.ts$/.test(n)),
  countOf((n) => /tests\/main\.spec\.ts$/.test(n)),
  countOf((n) => /tests\/security\.spec\.ts$/.test(n)),
  countOf((n) => /tests\/installer\.spec\.ts$/.test(n)),
  countOf((n) => /tests\/components\/.*\.spec\.ts$/.test(n))
]
const categorized = counts.reduce((a, b) => a + b, 0)
if (categorized !== total) {
  errors.push(`分类测试数之和 ${categorized} 与总数 ${total} 不一致，请检查 sync-meta.mjs 的分类规则`)
}

function requirePattern(source, regex, label) {
  if (!regex.test(source)) {
    errors.push(`${label}：未匹配到预期模式 ${regex}`)
    return false
  }
  return true
}

const updates = []

updates.push({
  file: 'README.md',
  transform(source) {
    return source.replace(/material-balancer-\d+\.\d+\.\d+-/g, `material-balancer-${version}-`)
  }
})

updates.push({
  file: 'docs/使用手册.md',
  transform(source) {
    let s = source.replace(/material-balancer-\d+\.\d+\.\d+-/g, `material-balancer-${version}-`)
    requirePattern(s, /> 版本 v\d+\.\d+\.\d+ ｜/, 'docs/使用手册.md 版本行')
    s = s.replace(/> 版本 v\d+\.\d+\.\d+ ｜/, `> 版本 v${version} ｜`)
    return s
  }
})

updates.push({
  file: 'docs/麒麟V10安装与故障排查.md',
  transform(source) {
    return source.replace(/material-balancer-\d+\.\d+\.\d+-/g, `material-balancer-${version}-`)
  }
})

updates.push({
  file: 'docs/项目文件结构说明.md',
  transform(source) {
    let s = source.replace(/\d+( 个测试)/g, `${total}$1`)
    s = s.replace(/\d+( 个用例)/g, `${total}$1`)
    return s
  }
})

updates.push({
  file: 'scripts/build-ppt.cjs',
  transform(source) {
    let s = source
    requirePattern(s, /s\.addText\("v\d+\.\d+\.\d+", \{ x: 5\.99/, 'build-ppt 版本徽标')
    s = s.replace(/s\.addText\("v\d+\.\d+\.\d+", \{ x: 5\.99/, `s.addText("v${version}", { x: 5.99`)
    s = s.replace(/（2026-12，v\d+\.\d+\.\d+）/g, `（2026-12，v${version}）`)
    s = s.replace(/\["v\d+\.\d+\.\d+（当前）"/g, `["v${version}（当前）"`)
    s = s.replace(/\{ text: "v\d+\.\d+\.\d+ 更新（节选）："/g, `{ text: "v${version} 更新（节选）："`)
    s = s.replace(/· {3}v\d+\.\d+\.\d+ {3}· {3}MIT License/g, `·   v${version}   ·   MIT License`)

    requirePattern(s, /stat\(s, M, 2\.0, 3\.9, "\d+", "个自动化测试全绿"\)/, 'build-ppt 关键数字测试数')
    s = s.replace(
      /stat\(s, M, 2\.0, 3\.9, "\d+", "个自动化测试全绿"\)/,
      `stat(s, M, 2.0, 3.9, "${total}", "个自动化测试全绿")`
    )
    s = s.replace(/\["Vitest", "\d+ 个自动化测试", "辅"\]/, `["Vitest", "${total} 个自动化测试", "辅"]`)
    s = s.replace(/质量保障：\d+ 个测试组成的安全网/, `质量保障：${total} 个测试组成的安全网`)
    s = s.replace(
      /const gate = \["git push", "ESLint 检查", "类型检查", "\d+ 个测试"\]/,
      `const gate = ["git push", "ESLint 检查", "类型检查", "${total} 个测试"]`
    )
    s = s.replace(/\["tests\/", "\d+ 个用例的安全网"\]/, `["tests/", "${total} 个用例的安全网"]`)
    s = s.replace(/\d+ 项测试与安装器验收/g, `${total} 项测试与安装器验收`)
    requirePattern(s, /name: "测试用例数"/, 'build-ppt 质量保障图表')
    s = s.replace(
      /(name: "测试用例数",\s*labels: \[[^\]]*\],\s*values: \[)[0-9, ]+(\])/,
      `$1${counts.join(', ')}$2`
    )
    return s
  }
})

let changed = 0
for (const { file, transform } of updates) {
  const full = path.join(root, file)
  if (!fs.existsSync(full)) {
    errors.push(`文件不存在：${file}`)
    continue
  }
  const before = fs.readFileSync(full, 'utf-8')
  const after = transform(before)
  if (after === before) continue
  changed++
  if (checkOnly) {
    const b = before.split(/\r?\n/)
    const a = after.split(/\r?\n/)
    const line = b.findIndex((v, i) => v !== a[i])
    const detail = line >= 0 ? `第 ${line + 1} 行：${(b[line] || '').trim().slice(0, 80)}` : ''
    console.error(`✗ ${file} 与元数据不一致${detail ? `（${detail}）` : ''}`)
  } else {
    fs.writeFileSync(full, after, 'utf-8')
    console.log(`✓ 已同步 ${file}`)
  }
}

if (errors.length) {
  for (const e of errors) console.error(`✗ ${e}`)
  process.exit(1)
}

if (checkOnly) {
  if (changed > 0) {
    console.error(`\n元数据校验失败：${changed} 个文件需要同步。请运行 npm run meta:sync`)
    process.exit(1)
  }
  console.log(`✓ 文档 / PPT 脚本元数据一致：v${version}，${total} 项测试（分类 ${counts.join(' / ')}）`)
} else {
  console.log(`✓ 元数据同步完成：v${version}，${total} 项测试，更新 ${changed} 个文件`)
  if (changed > 0) console.log('提示：运行 npm run ppt 重新生成 docs/系统介绍.pptx')
}
