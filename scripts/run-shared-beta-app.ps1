$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$projectId = 'demo-forge-rivals'
$env:NEXT_PUBLIC_USE_FIREBASE_EMULATORS = 'true'
$env:NEXT_PUBLIC_FIREBASE_PROJECT_ID = $projectId
$env:GCLOUD_PROJECT = $projectId
$env:GCP_PROJECT = $projectId
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
$env:FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
$env:FIREBASE_ADMIN_USE_ADC = 'false'
Write-Host 'Building Shared Beta with emulator mode enabled...' -ForegroundColor Cyan
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Shared Beta build failed. App startup blocked.' }
Write-Host 'Starting Forge Rivals Shared Beta on port 9002...' -ForegroundColor Green
npm run start -- -H 0.0.0.0 -p 9002
