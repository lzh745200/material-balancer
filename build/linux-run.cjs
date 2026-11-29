const fs = require('fs')
const path = require('path')
const { pipeline } = require('stream/promises')

const MARKER = '__MATERIAL_BALANCER_PAYLOAD_BELOW__'

/**
 * 把 tar.gz 追加到 shell 头后，生成单文件自解压安装器。
 * 解压阶段只依赖 bash/tar，不经过 kylin-installer。
 */
async function createLinuxRunInstaller(tarPath, headerPath) {
  if (!tarPath.endsWith('.tar.gz')) {
    throw new Error(`不支持的 Linux 产物：${tarPath}`)
  }
  const header = fs
    .readFileSync(headerPath || path.join(__dirname, 'linux-installer.sh'), 'utf-8')
    .replace(/\r\n/g, '\n')
  if (!header.includes(MARKER)) {
    throw new Error('自解压安装器头缺少载荷标记')
  }
  if (!header.endsWith('\n')) {
    throw new Error('自解压安装器头必须以换行结尾')
  }

  const output = tarPath.replace(/\.tar\.gz$/, '-installer.run')
  const temp = `${output}.tmp`
  try {
    await fs.promises.writeFile(temp, header, { mode: 0o755 })
    await pipeline(
      fs.createReadStream(tarPath),
      fs.createWriteStream(temp, { flags: 'a', mode: 0o755 })
    )
    fs.chmodSync(temp, 0o755)
    fs.renameSync(temp, output)
  } catch (err) {
    fs.rmSync(temp, { force: true })
    throw err
  }
  return output
}

module.exports = { createLinuxRunInstaller, MARKER }
