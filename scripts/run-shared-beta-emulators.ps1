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
$emulatorArgs = @('--config','firebase.shared-beta.json','emulators:start','--only','auth,firestore,functions','--project',$projectId)
if (Test-Path (Join-Path $dataDir 'firebase-export-metadata.json')) {
  $emulatorArgs += @('--import',$dataDir)
} else {
  Write-Host 'No previous emulator export found. Starting with an empty disposable world.' -ForegroundColor Yellow
}
$emulatorArgs += @('--export-on-exit',$dataDir)
npx firebase @emulatorArgs
if ($LASTEXITCODE -ne 0) { Write-Host 'Emulator stopped with an error. Check logs and backup before restarting.' -ForegroundColor Red }
