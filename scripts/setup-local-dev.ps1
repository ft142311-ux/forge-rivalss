$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Get-CommandPath([string]$Name) {
  $cmd = Get-Command $Name -ErrorAction SilentlyContinue
  if ($cmd) { return $cmd.Source }
  return $null
}

$missing = @()
$node = Get-CommandPath 'node'
$npm = Get-CommandPath 'npm'
$java = Get-CommandPath 'java'
$winget = Get-CommandPath 'winget'

$nodeVersion = $null
if (-not $node) {
  $missing += 'Node.js 24 LTS'
} else {
  $nodeVersion = (& node -p "process.versions.node").Trim()
  if (-not $nodeVersion.StartsWith('24.')) {
    throw "Unsupported Node.js version $nodeVersion. Install Node.js 24 LTS before continuing; dependencies were not installed."
  }
}

if (-not $npm) { $missing += 'npm' }
if (-not $java) {
  $missing += 'Java 21 JDK (required by Firebase Emulator Suite)'
} else {
  $javaVersionOutput = (& java -version 2>&1 | Out-String)
  if ($javaVersionOutput -notmatch 'version "21(?:\\.|")') {
    throw "Java 21 is required by the local setup. Detected: $($javaVersionOutput.Trim()). Dependencies were not installed."
  }
}

if ($missing.Count -gt 0) {
  if (-not $winget) {
    Write-Host 'Missing prerequisites:' -ForegroundColor Yellow
    $missing | ForEach-Object { Write-Host " - $_" }
    throw 'Install Windows App Installer (winget), Node.js 24 LTS and Eclipse Temurin JDK 21, then rerun this script.'
  }

  if (-not $node -or -not $npm) {
    Write-Host 'Installing Node.js 24 LTS...' -ForegroundColor Cyan
    winget install --id OpenJS.NodeJS.24 --exact --accept-package-agreements --accept-source-agreements
  }
  if (-not $java) {
    Write-Host 'Installing Eclipse Temurin JDK 21...' -ForegroundColor Cyan
    winget install --id EclipseAdoptium.Temurin.21.JDK --exact --accept-package-agreements --accept-source-agreements
  }

  Write-Host ''
  Write-Host 'Prerequisites were installed or requested. Close this terminal, open a new PowerShell window, and rerun:' -ForegroundColor Green
  Write-Host '  powershell -ExecutionPolicy Bypass -File .\scripts\setup-local-dev.ps1'
  exit 0
}

Write-Host "Node: $(& node --version) (supported major 24)" -ForegroundColor Green
Write-Host "npm:  $(& npm --version)" -ForegroundColor Green
Write-Host "Java: installed" -ForegroundColor Green

if (-not (Test-Path (Join-Path $root '.env.local'))) {
  Copy-Item (Join-Path $root '.env.example') (Join-Path $root '.env.local')
  Write-Host 'Created .env.local from .env.example. No credentials were added.' -ForegroundColor Yellow
} else {
  Write-Host 'Existing .env.local preserved.' -ForegroundColor Green
}

Write-Host 'Installing root dependencies from package-lock.json...' -ForegroundColor Cyan
npm ci
if ($LASTEXITCODE -ne 0) { throw 'Root npm ci failed.' }

Write-Host 'Installing Firebase Functions dependencies...' -ForegroundColor Cyan
Push-Location (Join-Path $root 'functions')
try {
  npm ci
  if ($LASTEXITCODE -ne 0) { throw 'Functions npm ci failed.' }
} finally {
  Pop-Location
}

Write-Host ''
Write-Host 'Local development prerequisites and dependencies are ready.' -ForegroundColor Green
Write-Host 'No Firebase reset, import, seed, deploy, or production operation was run.' -ForegroundColor Green
Write-Host 'Next: npm run local:emulator'
