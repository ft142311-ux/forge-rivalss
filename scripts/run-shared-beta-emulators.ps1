$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$projectId = 'demo-forge-rivals'
$dataDir = Join-Path $root '.shared-beta-data'
$env:NEXT_PUBLIC_USE_FIREBASE_EMULATORS = 'true'
$env:NEXT_PUBLIC_FIREBASE_PROJECT_ID = $projectId
$env:GCLOUD_PROJECT = $projectId
$env:GCP_PROJECT = $projectId
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
$env:FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
$env:FIREBASE_ADMIN_USE_ADC = 'false'
Write-Host "Forge Rivals Shared Beta Emulator - $projectId" -ForegroundColor Cyan
npx firebase --config firebase.shared-beta.json emulators:start --only auth,firestore,functions --project $projectId --import $dataDir --export-on-exit $dataDir
if ($LASTEXITCODE -ne 0) { Write-Host 'Emulator stopped with an error. Check logs and backup before restarting.' -ForegroundColor Red }
