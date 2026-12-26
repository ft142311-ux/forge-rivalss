$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not (Test-Path (Join-Path $root 'node_modules'))) {
  throw 'Dependencies are missing. Run npm ci from the project root first.'
}

$nodeVersion = (& node -p "process.versions.node").Trim()
if (-not $nodeVersion.StartsWith('22.')) {
  Write-Warning "Project validation baseline uses Node.js 22; detected $nodeVersion."
}

# Force this launcher and its child terminals onto the disposable local emulator
# project. Existing .env.local values cannot redirect these processes to cloud.
$env:NEXT_PUBLIC_USE_FIREBASE_EMULATORS = 'true'
$env:GCLOUD_PROJECT = 'demo-forge-rivals'
$env:GCP_PROJECT = 'demo-forge-rivals'
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080'
$env:FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099'

$emulatorCommand = "Set-Location '$root'; Write-Host 'Forge-Rivals local Firebase Emulator - demo-forge-rivals' -ForegroundColor Cyan; npm run emulators:lan"
$gameCommand = "Set-Location '$root'; Write-Host 'Forge-Rivals LAN game server - port 9002' -ForegroundColor Cyan; npm run dev:lan"

Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $emulatorCommand)
Start-Sleep -Seconds 2
Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', $gameCommand)

Write-Host ''
Write-Host 'Local services are starting in two new PowerShell windows.' -ForegroundColor Green
Write-Host 'Connect your phone to the same private Wi-Fi and open one of these URLs:' -ForegroundColor Cyan
$addresses = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.AddressState -eq 'Preferred' } |
  Sort-Object InterfaceIndex |
  Select-Object -ExpandProperty IPAddress -Unique
foreach ($address in $addresses) {
  Write-Host "  http://${address}:9002"
}
Write-Host ''
Write-Host 'Do not expose emulator ports to public networks or the internet.' -ForegroundColor Yellow
Write-Host 'Close both service windows to stop the local game and emulators.'
