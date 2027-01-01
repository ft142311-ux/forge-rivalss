$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$projectId = 'demo-forge-rivals'
$dataDir = Join-Path $root '.shared-beta-data'
$configPath = Join-Path $root 'firebase.shared-beta.json'

function Fail([string]$message) {
  Write-Host "Shared Beta startup blocked: $message" -ForegroundColor Red
  exit 1
}
if (-not (Test-Path (Join-Path $root 'node_modules'))) { Fail 'Dependencies are missing. Run npm ci first.' }
if (-not (Test-Path $configPath)) { Fail "Missing $configPath." }
if (-not (Get-Command tailscale -ErrorAction SilentlyContinue)) { Fail 'Tailscale CLI is not installed or not on PATH.' }
& tailscale status | Out-Null
if ($LASTEXITCODE -ne 0) { Fail 'Tailscale is not connected.' }
$tailIp = (& tailscale ip -4 2>$null | Select-Object -First 1)
if (-not $tailIp -or $tailIp -notmatch '^100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.') { Fail 'Could not verify a Tailscale IPv4 address.' }

$nodeVersion = (& node -p "process.versions.node").Trim()
if (-not $nodeVersion.StartsWith('24.')) { Write-Warning "package.json declares Node 24.x; detected Node $nodeVersion." }

# Force emulator-only project identity for the app build and runtime.
$env:NEXT_PUBLIC_USE_FIREBASE_EMULATORS = 'true'
$env:NEXT_PUBLIC_FIREBASE_PROJECT_ID = $projectId
$env:GCLOUD_PROJECT = $projectId
$env:GCP_PROJECT = $projectId
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
$env:FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
$env:FIREBASE_ADMIN_USE_ADC = 'false'

New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
foreach ($port in @(9002, 9099, 8080, 5001, 4000)) {
  $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener) { Fail "TCP port $port is already in use (PID $($listener.OwningProcess))." }
}

Write-Host 'FORGE RIVALS SHARED BETA - PRE-FLIGHT' -ForegroundColor Cyan
Write-Host "Project: $projectId"
Write-Host "Tailscale IP: $tailIp"
Write-Host 'Emulator UI is loopback-only on port 4000.'
Write-Warning 'Verify Tailscale ACLs and Windows Firewall deny public inbound access to ports 9002, 9099, 8080 and 5001. This launcher does not modify firewall rules.'
Write-Warning 'Temporary QA only. Do not invite testers until firewall and ACL checks pass.'
$confirm = Read-Host 'Type START-SHARED-BETA to build and start the disposable emulator world'
if ($confirm -cne 'START-SHARED-BETA') { Fail 'Operator confirmation was not supplied.' }

$emulatorScript = Join-Path $PSScriptRoot 'run-shared-beta-emulators.ps1'
$appScript = Join-Path $PSScriptRoot 'run-shared-beta-app.ps1'
Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit','-ExecutionPolicy','Bypass','-File',$emulatorScript)
Start-Sleep -Seconds 5
Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit','-ExecutionPolicy','Bypass','-File',$appScript)
Write-Host 'Shared Beta startup commands launched.' -ForegroundColor Green
Write-Host ('Open from an approved Tailscale device: http://' + $tailIp + ':9002')
Write-Host 'Stop the emulator with Ctrl+C for a graceful export before closing its window.'
