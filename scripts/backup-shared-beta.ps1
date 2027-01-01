param(
  [Parameter(Mandatory = $true)]
  [ValidateNotNullOrEmpty()]
  [string]$DestinationRoot,

  [ValidateRange(1, 100)]
  [int]$RetainCount = 10
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = Join-Path $root '.shared-beta-data'
$resolvedDestination = [System.IO.Path]::GetFullPath($DestinationRoot)
$resolvedRoot = [System.IO.Path]::GetFullPath($root)

function Fail([string]$message) {
  Write-Host "Shared Beta backup blocked: $message" -ForegroundColor Red
  exit 1
}

if (-not (Test-Path $source -PathType Container)) { Fail "No emulator export directory found at $source." }
$metadata = Join-Path $source 'firebase-export-metadata.json'
if (-not (Test-Path $metadata -PathType Leaf)) { Fail 'Firebase export manifest is missing. Stop the Emulator gracefully and wait for export-on-exit.' }

foreach ($port in @(8080, 9099, 5001, 4000)) {
  $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener) { Fail "Emulator port $port is still listening (PID $($listener.OwningProcess)). Stop the Emulator before backing up." }
}

$rootPrefix = $resolvedRoot.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
if (
  $resolvedDestination.Equals($resolvedRoot, [System.StringComparison]::OrdinalIgnoreCase) -or
  $resolvedDestination.StartsWith($rootPrefix, [System.StringComparison]::OrdinalIgnoreCase)
) {
  Fail 'Backup destination must be outside the repository folder.'
}
New-Item -ItemType Directory -Force -Path $resolvedDestination | Out-Null

$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmssZ')
$archive = Join-Path $resolvedDestination "forge-rivals-shared-beta-$stamp.zip"
$tempArchive = "$archive.partial.zip"
$manifestPath = "$archive.sha256.json"

try {
  Compress-Archive -Path (Join-Path $source '*') -DestinationPath $tempArchive -CompressionLevel Optimal
  if (-not (Test-Path $tempArchive -PathType Leaf)) { throw 'Archive was not created.' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::OpenRead($tempArchive)
  try {
    if ($zip.Entries.Count -lt 2) { throw 'Archive contains too few entries to be a complete emulator export.' }
    if (-not ($zip.Entries | Where-Object { $_.FullName -eq 'firebase-export-metadata.json' })) {
      throw 'Archive does not contain the Firebase export manifest.'
    }
  } finally {
    $zip.Dispose()
  }
  $hash = (Get-FileHash -Path $tempArchive -Algorithm SHA256).Hash
  Move-Item -Path $tempArchive -Destination $archive
  $manifest = [ordered]@{
    product = 'Forge Rivals Shared Beta'
    projectId = 'demo-forge-rivals'
    createdAtUtc = (Get-Date).ToUniversalTime().ToString('o')
    archive = (Split-Path -Leaf $archive)
    sha256 = $hash
    source = 'Firebase Emulator export after graceful shutdown'
    restoreNote = 'Restore only into a separate disposable Emulator first. Never import into hosted Beta or Production.'
  }
  $manifest | ConvertTo-Json -Depth 5 | Set-Content -Path $manifestPath -Encoding UTF8
  if ((Get-FileHash -Path $archive -Algorithm SHA256).Hash -ne $hash) { throw 'Post-copy SHA-256 verification failed.' }
  Write-Host "Verified backup: $archive" -ForegroundColor Green
  Write-Host "SHA-256: $hash"
} catch {
  if (Test-Path $tempArchive) { Remove-Item -Force $tempArchive }
  throw
}

# Retention runs only after the newest archive and checksum have been verified.
$archives = @(Get-ChildItem -Path $resolvedDestination -Filter 'forge-rivals-shared-beta-*.zip' -File | Sort-Object LastWriteTimeUtc -Descending)
if ($archives.Count -gt $RetainCount) {
  foreach ($old in $archives | Select-Object -Skip $RetainCount) {
    $sidecar = "$($old.FullName).sha256.json"
    Remove-Item -Force $old.FullName
    if (Test-Path $sidecar) { Remove-Item -Force $sidecar }
  }
}
