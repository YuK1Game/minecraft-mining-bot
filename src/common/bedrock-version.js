'use strict'

// Runtime action formats are validated for these releases, not every version the
// transport library can negotiate. Keep the previous fixture/runtime version
// available explicitly, but default Realm connections to the current release.
const BEDROCK_DEFAULT = '1.26.70'
const BEDROCK_SUPPORTED = Object.freeze(['1.26.60', BEDROCK_DEFAULT])
const supportsBedrock = version => BEDROCK_SUPPORTED.includes(version)
const bedrockLabel = BEDROCK_SUPPORTED.join(' / ')

function resolveBedrockVersion (configured, protocolVersions) {
  const version = configured ?? BEDROCK_DEFAULT
  if (!supportsBedrock(version) || !Object.hasOwn(protocolVersions ?? {}, version)) {
    throw new Error(`未対応のBedrock接続バージョンです: ${version}（対応: ${bedrockLabel}）`)
  }
  return version
}

module.exports = { BEDROCK_DEFAULT, BEDROCK_SUPPORTED, bedrockLabel, supportsBedrock, resolveBedrockVersion }
