$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$projectId = 'demo-forge-rivals'
$dataDir = Join-Path $root '.local-emulator-data'
$configPath = Join-Path $root 'firebase.json'

function Fail([string]$message) {
  Write-Host "Local Forge Rivals startup blocked: $message" -ForegroundColor Red
  exit 1
}

if (-not (Test-Path (Join-Path $root 'node_modules'))) { Fail 'Root dependencies are missing. Run npm run setup:local first.' }
if (-not (Test-Path (Join-Path $root 'functions/node_modules'))) { Fail 'Firebase Functions dependencies are missing. Run npm run setup:local first.' }
if (-not (Test-Path $configPath)) { Fail 'firebase.json is missing.' }

$package = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw | ConvertFrom-Json
$nodeVersion = (& node -p "process.versions.node").Trim()
$requiredNodeMajor = [regex]::Match([string]$package.engines.node, '^\s*(?:\^|>=|~)?(\d+)').Groups[1].Value
if (-not $requiredNodeMajor) { Fail "Cannot determine required Node.js major from package.json engines.node ($($package.engines.node))." }
if (([version]$nodeVersion).Major -ne [int]$requiredNodeMajor) {
  Fail "This launcher follows package.json engines.node ($($package.engines.node)); detected Node.js $nodeVersion."
}

foreach ($port in @(9002, 9099, 8080, 5001, 4000)) {
  $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($listener) { Fail "TCP port $port is already in use (PID $($listener.OwningProcess)). Stop that process before starting local services." }
}

$env:NEXT_PUBLIC_USE_FIREBASE_EMULATORS = 'true'
$env:NEXT_PUBLIC_FIREBASE_PROJECT_ID = $projectId
$env:GCLOUD_PROJECT = $projectId
$env:GCP_PROJECT = $projectId
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
$env:FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
$env:FIREBASE_ADMIN_USE_ADC = 'false'

New-Item -ItemType Directory -Force -Path $dataDir | Out-Null
$emulatorArgs = @('--config', 'firebase.json', 'emulators:start', '--only', 'auth,firestore,functions', '--project', $projectId)
if (Test-Path (Join-Path $dataDir 'firebase-export-metadata.json')) {
  $emulatorArgs += @('--import', $dataDir)
} else {
  Write-Host 'No prior local export found. A new disposable local world will be created.' -ForegroundColor Yellow
}
$emulatorArgs += @('--export-on-exit', $dataDir)

$emulatorCommand = "Set-Location '$root'; npx firebase " + ($emulatorArgs -join ' ')
$appCommand = "Set-Location '$root'; npx next dev --turbopack -H 127.0.0.1 -p 9002"

Write-Host 'Starting loopback-only Firebase Emulator...' -ForegroundColor Cyan
Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $emulatorCommand)

$ready = $false
for ($attempt = 0; $attempt -lt 30; $attempt++) {
  $authReady = Get-NetTCPConnection -LocalPort 9099 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  $firestoreReady = Get-NetTCPConnection -LocalPort 8080 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  $functionsReady = Get-NetTCPConnection -LocalPort 5001 -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($authReady -and $firestoreReady -and $functionsReady) {
    $ready = $true
    break
  }
  Start-Sleep -Seconds 2
}
if (-not $ready) {
  Fail 'Auth, Firestore and Functions Emulators did not all become ready within 60 seconds. Check the Emulator terminal; the app was not started.'
}
Write-Host 'Auth, Firestore and Functions Emulators are listening. Starting the app...' -ForegroundColor Green
Write-Host 'Starting loopback-only Next.js development server...' -ForegroundColor Cyan
Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $appCommand)

Write-Host ''
Write-Host 'Local Forge Rivals services launched.' -ForegroundColor Green
Write-Host 'Game:        http://127.0.0.1:9002'
Write-Host 'Emulator UI: http://127.0.0.1:4000'
Write-Host "Firebase project: $projectId"
Write-Host "Persistent local Emulator export: $dataDir"
Write-Host 'Stop the Emulator with Ctrl+C and wait for export-on-exit before shutting down Windows.'
