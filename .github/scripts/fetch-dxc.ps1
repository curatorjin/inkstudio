# Downloads the open-source DXC shader compiler that is shipped with the Windows build and points
# INK_DXC_DIR (read by src-tauri/build.rs) at it. The version and its SHA-256 are pinned, so every
# build ships the same published file instead of whatever Windows SDK the runner has.
$ErrorActionPreference = 'Stop'

$tag = 'v1.9.2602.24'
$asset = 'dxc_2026_05_27.zip'
$sha256 = 'cf658aacf070d3045e31b8f1f8a696c2945f37c1095019481ef7c513368db3b4'

$zip = Join-Path $env:RUNNER_TEMP $asset
$dir = Join-Path $env:RUNNER_TEMP 'dxc'
Invoke-WebRequest -Uri "https://github.com/microsoft/DirectXShaderCompiler/releases/download/$tag/$asset" -OutFile $zip

$actual = (Get-FileHash -Algorithm SHA256 $zip).Hash
if ($actual -ne $sha256) {
  throw "SHA-256 of $asset is $actual, expected $sha256."
}

Expand-Archive -Path $zip -DestinationPath $dir -Force
$bin = Join-Path $dir 'bin\x64'
if (-not (Test-Path (Join-Path $bin 'dxcompiler.dll'))) {
  throw "dxcompiler.dll not found in $bin."
}
"INK_DXC_DIR=$bin" | Out-File -FilePath $env:GITHUB_ENV -Encoding utf8 -Append
