$ErrorActionPreference = 'Stop'

$root = 'D:\Projects\forge-rivalss-feature-beta-fresh-season-one'
$node = 'D:\Tools\node22\node.exe'
$npm = 'D:\Tools\node22\npm.cmd'
$javaHome = 'D:\Tools\jdk21'

if (-not (Test-Path (Join-Path $root 'package.json'))) {
  throw "Project not found: $root"
}

$env:JAVA_HOME = $javaHome
$env:Path = "D:\Tools\node22;D:\Tools\jdk21\bin;$env:Path"
$env:NEXT_PUBLIC_USE_FIREBASE_EMULATORS = 'true'
$env:GCLOUD_PROJECT = 'demo-forge-rivals'
$env:GCP_PROJECT = 'demo-forge-rivals'
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
$env:FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'
$env:FRESH_LOCAL_WORLD = 'true'

Set-Location $root

Write-Host 'Starting Firebase Emulator Suite...' -ForegroundColor Cyan
Start-Process -FilePath 'powershell.exe' -ArgumentList @(
  '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command',
  "Set-Location '$root'; `$env:JAVA_HOME='$javaHome'; `$env:Path='D:\Tools\node22;D:\Tools\jdk21\bin;`$env:Path'; `$env:GCLOUD_PROJECT='demo-forge-rivals'; npm run emulators:lan"
)

$ready = $false
for ($i = 0; $i -lt 60; $i++) {
  Start-Sleep -Seconds 1
  $connection = Get-NetTCPConnection -State Listen -LocalPort 8080 -ErrorAction SilentlyContinue
  if ($connection) { $ready = $true; break }
}
if (-not $ready) { throw 'Firestore Emulator did not start on 127.0.0.1:8080 within 60 seconds.' }

Write-Host 'Checking local Season 1 world...' -ForegroundColor Cyan
$docUrl = 'http://127.0.0.1:8080/v1/projects/demo-forge-rivals/databases/(default)/documents/system_v1/season_config'
Write-Host 'Rebuilding local Season 1 with a fresh start time...' -ForegroundColor Yellow
& $node (Join-Path $root 'scripts/rebuild-season1-emulator.cjs')
if ($LASTEXITCODE -ne 0) { throw 'Season 1 world creation failed.' }

Write-Host 'Starting Forge Rivals on http://localhost:9002 ...' -ForegroundColor Green
Start-Process -FilePath 'powershell.exe' -ArgumentList @(
  '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command',
  "Set-Location '$root'; `$env:JAVA_HOME='$javaHome'; `$env:Path='D:\Tools\node22;D:\Tools\jdk21\bin;`$env:Path'; `$env:NEXT_PUBLIC_USE_FIREBASE_EMULATORS='true'; `$env:GCLOUD_PROJECT='demo-forge-rivals'; `$env:GCP_PROJECT='demo-forge-rivals'; `$env:FIRESTORE_EMULATOR_HOST='127.0.0.1:8080'; `$env:FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099'; npm run dev"
)

Write-Host 'Forge Rivals is starting. Keep the emulator and game windows open.' -ForegroundColor Green
Write-Host 'Open http://localhost:9002' -ForegroundColor Cyan
