param(
  [Parameter(Mandatory = $true)]
  [ValidateNotNullOrEmpty()]
  [string]$ArchivePath
)

$ErrorActionPreference = 'Stop'
$archive = (Resolve-Path -LiteralPath $ArchivePath).Path
$sidecar = "$archive.sha256.json"

function Fail([string]$message) {
  Write-Host "Shared Beta backup verification failed: $message" -ForegroundColor Red
  exit 1
}

if (-not (Test-Path -LiteralPath $sidecar -PathType Leaf)) { Fail "Checksum sidecar not found: $sidecar" }

try {
  $manifest = Get-Content -LiteralPath $sidecar -Raw | ConvertFrom-Json
} catch {
  Fail "Checksum sidecar is not valid JSON: $($_.Exception.Message)"
}

if ($manifest.product -ne 'Forge Rivals Shared Beta') { Fail 'Unexpected backup product marker.' }
if ($manifest.projectId -ne 'demo-forge-rivals') { Fail 'Unexpected Firebase Emulator project ID.' }
if ($manifest.archive -ne (Split-Path -Leaf $archive)) { Fail 'Archive filename does not match the sidecar.' }
if ($manifest.sha256 -notmatch '^[A-Fa-f0-9]{64}$') { Fail 'Sidecar SHA-256 value is malformed.' }

$actualHash = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash
if ($actualHash -ne $manifest.sha256) { Fail 'Archive SHA-256 does not match the sidecar.' }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($archive)
try {
  if ($zip.Entries.Count -lt 2) { Fail 'Archive contains too few entries.' }
  $metadata = $zip.Entries | Where-Object { $_.FullName -eq 'firebase-export-metadata.json' } | Select-Object -First 1
  if (-not $metadata) { Fail 'Firebase export manifest is missing from the archive.' }
  $stream = $metadata.Open()
  try {
    $reader = [System.IO.StreamReader]::new($stream)
    try { $firebaseMetadata = $reader.ReadToEnd() } finally { $reader.Dispose() }
  } finally { $stream.Dispose() }
  try { $null = $firebaseMetadata | ConvertFrom-Json } catch { Fail 'Embedded Firebase export manifest is invalid JSON.' }
} finally {
  $zip.Dispose()
}

Write-Host "Verified Shared Beta backup: $archive" -ForegroundColor Green
Write-Host "SHA-256: $actualHash"
Write-Host 'This verifies archive integrity only. Restore must be tested separately in a disposable Emulator.'
