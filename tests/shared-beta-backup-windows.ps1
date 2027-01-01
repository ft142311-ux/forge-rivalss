$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repoRoot '.shared-beta-data'
$destination = Join-Path $env:TEMP ("forge-rivals-backup-test-" + [guid]::NewGuid().ToString('N'))
$backupScript = Join-Path $repoRoot 'scripts\backup-shared-beta.ps1'
$verifyScript = Join-Path $repoRoot 'scripts\verify-shared-beta-backup.ps1'

try {
  if (Test-Path $source) { throw "Refusing to overwrite existing test source directory: $source" }
  New-Item -ItemType Directory -Force -Path $source | Out-Null
  New-Item -ItemType Directory -Force -Path (Join-Path $source 'firestore_export') | Out-Null
  @{
    version = 'test-fixture'
    firestore = @{ version = 'test' }
  } | ConvertTo-Json -Depth 5 | Set-Content -Path (Join-Path $source 'firebase-export-metadata.json') -Encoding UTF8
  '{"fixture":"shared-beta-backup-test"}' | Set-Content -Path (Join-Path $source 'firestore_export\fixture.json') -Encoding UTF8

  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $backupScript -DestinationRoot $destination
  if ($LASTEXITCODE -ne 0) { throw "Backup script failed with exit code $LASTEXITCODE" }

  $archive = Get-ChildItem -Path $destination -Filter 'forge-rivals-shared-beta-*.zip' -File | Select-Object -First 1
  if (-not $archive) { throw 'Backup archive was not created.' }

  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $verifyScript -ArchivePath $archive.FullName
  if ($LASTEXITCODE -ne 0) { throw "Backup verifier rejected a valid archive (exit $LASTEXITCODE)." }

  $corrupt = Join-Path $destination 'corrupt-copy.zip'
  Copy-Item -LiteralPath $archive.FullName -Destination $corrupt
  Add-Content -LiteralPath $corrupt -Value 'corruption'
  $corruptSidecar = Get-Content -LiteralPath "$($archive.FullName).sha256.json" -Raw | ConvertFrom-Json
  $corruptSidecar.archive = Split-Path -Leaf $corrupt
  $corruptSidecar | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath "$corrupt.sha256.json" -Encoding UTF8
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $verifyScript -ArchivePath $corrupt
  if ($LASTEXITCODE -eq 0) { throw 'Backup verifier accepted a corrupted archive.' }
  $global:LASTEXITCODE = 0

  Write-Host 'Shared Beta backup create/verify/corruption tests passed.' -ForegroundColor Green
} finally {
  if (Test-Path $source) { Remove-Item -LiteralPath $source -Recurse -Force }
  if (Test-Path $destination) { Remove-Item -LiteralPath $destination -Recurse -Force }
}
