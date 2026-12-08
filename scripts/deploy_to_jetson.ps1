<#
.SYNOPSIS
  Builds the IVLMF Tablet PWA on your Windows PC, syncs the code + ML artifacts
  (+ optional cleaned dataset) to your Jetson Orin Nano over SSH, and runs the
  hardware-safe setup_jetson_edge.sh provisioning script.

.EXAMPLE
  .\scripts\deploy_to_jetson.ps1 -JetsonHost 192.168.1.50 -JetsonUser jetson -SeedDatabase

.EXAMPLE
  .\scripts\deploy_to_jetson.ps1 -JetsonHost ivlmf-nano.local -JetsonUser nvidia -SkipFrontendBuild
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true, HelpMessage = "IP address or hostname of your Jetson Nano on LAN")]
  [string]$JetsonHost,

  [Parameter(Mandatory = $false)]
  [string]$JetsonUser = "jetson",

  [Parameter(Mandatory = $false)]
  [string]$RemoteDir = "~/IVLMF",

  [Parameter(Mandatory = $false)]
  [switch]$SeedDatabase,

  [Parameter(Mandatory = $false)]
  [switch]$SetupHotspot,

  [Parameter(Mandatory = $false)]
  [string]$HotspotSsid = "IVLMF-Workshop",

  [Parameter(Mandatory = $false)]
  [string]$HotspotPassword = "ValveEdge2026",

  [Parameter(Mandatory = $false)]
  [switch]$SkipFrontendBuild
)

$ErrorActionPreference = "Stop"
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$TargetSsh = "$JetsonUser@$JetsonHost"

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host " IVLMF Windows -> Jetson Nano Safe Deployment" -ForegroundColor Cyan
Write-Host " Target : $TargetSsh ($RemoteDir)" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

# 1. Verify required ML artifacts exist locally before touching the Jetson
$RequiredArtifacts = @(
  "artifacts/jetson_pytorch/health_index_nano.onnx",
  "artifacts/jetson_pytorch/preprocess.json",
  "artifacts/sklearn/model_b.joblib",
  "artifacts/sklearn/model_c.joblib",
  "artifacts/sklearn/model_d.joblib",
  "artifacts/sklearn/anomaly_if.joblib"
)
foreach ($rel in $RequiredArtifacts) {
  $full = Join-Path $RepoRoot $rel
  if (-not (Test-Path $full)) {
    throw "Missing required ML artifact: $rel. Run training/export scripts on PC first."
  }
}

# 2. Build Tablet PWA on PC so the Jetson doesn't need Node.js / heavy RAM compilation
if (-not $SkipFrontendBuild) {
  Write-Host "[1/4] Building Tablet PWA production bundle on PC..." -ForegroundColor Yellow
  Push-Location (Join-Path $RepoRoot "apps/frontend")
  try {
    npm.cmd run build
    if ($LASTEXITCODE -ne 0) {
      throw "Frontend build failed with exit code $LASTEXITCODE"
    }
  } finally {
    Pop-Location
  }
} else {
  Write-Host "[1/4] Skipping PC frontend build (-SkipFrontendBuild)." -ForegroundColor DarkGray
}

# 3. Package clean deployment archive (excludes .venv, node_modules, .git)
Write-Host "[2/4] Packaging backend, built PWA, and trained artifacts..." -ForegroundColor Yellow
$TempTar = Join-Path $env:TEMP "ivlmf_jetson_bundle.tar.gz"
if (Test-Path $TempTar) { Remove-Item $TempTar -Force }

$IncludePaths = @(
  "apps/backend/app",
  "apps/backend/alembic",
  "apps/backend/alembic.ini",
  "apps/backend/requirements.txt",
  "artifacts/jetson_pytorch",
  "artifacts/sklearn",
  "scripts/__init__.py",
  "scripts/clean_ivlmf_dataset.py",
  "scripts/train_ivlmf_sklearn.py",
  "scripts/train_and_export_nano_pytorch.py",
  "scripts/setup_jetson_edge.sh"
)

if (Test-Path (Join-Path $RepoRoot "apps/frontend/dist")) {
  $IncludePaths += "apps/frontend/dist"
}
if ($SeedDatabase -and (Test-Path (Join-Path $RepoRoot "data/cleaned_ivlmf_v2.csv"))) {
  $IncludePaths += "data/cleaned_ivlmf_v2.csv"
}

Push-Location $RepoRoot
try {
  tar.exe -czf $TempTar `
    --exclude="__pycache__" `
    --exclude="*.pyc" `
    --exclude="apps/backend/app/.env" `
    @IncludePaths
  if ($LASTEXITCODE -ne 0) {
    throw "tar packaging failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

$BundleSizeMb = [math]::Round((Get-Item $TempTar).Length / 1MB, 2)
Write-Host "  -> Packaged $BundleSizeMb MB archive." -ForegroundColor Green

# 4. Upload archive over SSH & execute setup_jetson_edge.sh on Jetson
Write-Host "[3/4] Uploading archive to $TargetSsh..." -ForegroundColor Yellow
ssh $TargetSsh "mkdir -p $RemoteDir"
if ($LASTEXITCODE -ne 0) { throw "SSH connection to $TargetSsh failed." }

scp $TempTar "${TargetSsh}:${RemoteDir}/ivlmf_jetson_bundle.tar.gz"
if ($LASTEXITCODE -ne 0) { throw "SCP upload failed." }

Remove-Item $TempTar -Force -ErrorAction SilentlyContinue

$RemoteFlags = @()
if ($SeedDatabase) { $RemoteFlags += "--seed" }
if ($SetupHotspot) {
  $RemoteFlags += "--setup-hotspot"
  $RemoteFlags += "--ssid '$HotspotSsid'"
  $RemoteFlags += "--wifi-pass '$HotspotPassword'"
}
$FlagString = $RemoteFlags -join " "

Write-Host "[4/4] Running setup_jetson_edge.sh on Jetson (sudo password may be prompted)..." -ForegroundColor Yellow
$RemoteCmd = "cd $RemoteDir && tar -xzf ivlmf_jetson_bundle.tar.gz && rm -f ivlmf_jetson_bundle.tar.gz && sed -i 's/\r$//' scripts/setup_jetson_edge.sh && chmod +x scripts/setup_jetson_edge.sh && ./scripts/setup_jetson_edge.sh $FlagString"

ssh -t $TargetSsh $RemoteCmd
if ($LASTEXITCODE -ne 0) {
  throw "Remote Jetson setup exited with code $LASTEXITCODE"
}

Write-Host "Deployment to Jetson completed successfully!" -ForegroundColor Green
