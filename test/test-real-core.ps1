param([string]$CorticoRoot = (Join-Path $PSScriptRoot '../../Cortico'))
$ErrorActionPreference = 'Stop'
$previous = $env:COO_TEST_CORTICO_ROOT
try {
    $env:COO_TEST_CORTICO_ROOT = (Resolve-Path -LiteralPath $CorticoRoot).Path
    $runner = Join-Path $env:COO_TEST_CORTICO_ROOT 'node_modules/vitest/vitest.mjs'
    & node $runner run --config (Join-Path $PSScriptRoot 'vitest.api6.config.mjs')
    $result = $LASTEXITCODE
} finally {
    $env:COO_TEST_CORTICO_ROOT = $previous
}
exit $result
