const { createLinuxRunInstaller } = require('./linux-run.cjs')

/**
 * 为每个 Linux tar.gz 生成对应的 .run 自解压一键安装器。
 * .run 完全不调用麒麟 kylin-installer，避免其 UnboundLocalError。
 */
exports.default = async function afterAllArtifactBuild(context) {
  const tarballs = (context.artifactPaths || []).filter((file) =>
    /linux-(x64|arm64)\.tar\.gz$/.test(file)
  )
  if (tarballs.length === 0) return []

  const additional = []
  for (const tarball of tarballs) {
    const output = await createLinuxRunInstaller(tarball)
    console.log(`[afterAllArtifactBuild] 一键安装器 -> ${output}`)
    additional.push(output)
  }
  return additional
}
