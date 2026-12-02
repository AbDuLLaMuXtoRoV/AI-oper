# One-click setup of the phone bridge computer at the office (Windows 11, cabled to the
# Uztelecom IPTV/SIP port). Started by SETUP.cmd. Safe to run again: finished steps are skipped.
# Steps: checks -> Node.js -> Linux (WSL) -> restart -> Ubuntu -> app -> Asterisk ->
#        Uztelecom network -> remote access (Tailscale + SSH) -> start.
param([switch]$CheckOnly)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue" # much faster downloads

$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$downloads = Join-Path $env:TEMP "dunyo-taxi-setup"
New-Item -ItemType Directory -Force -Path $downloads | Out-Null
Start-Transcript -Path (Join-Path $root "setup-log.txt") -Append | Out-Null

function Step($text) { Write-Host ""; Write-Host "== $text" -ForegroundColor Cyan }
function Done($text) { Write-Host "   OK: $text" -ForegroundColor Green }
function Fail($text) { Write-Host ""; Write-Host "STOPPED: $text" -ForegroundColor Red; Write-Host "Send a photo of this window to Tashkent."; Stop-Transcript | Out-Null; Read-Host "Press Enter to close"; exit 1 }

# Downloads an installer and refuses it unless it carries a valid signature from the expected company.
function Get-Installer($url, $file, $signer) {
  $path = Join-Path $downloads $file
  if (-not (Test-Path $path)) {
    Write-Host "   downloading $file ..."
    Invoke-WebRequest -Uri $url -OutFile $path -UseBasicParsing
  }
  $sig = Get-AuthenticodeSignature $path
  if ($sig.Status -ne "Valid" -or $sig.SignerCertificate.Subject -notlike "*$signer*") {
    Remove-Item $path -Force
    Fail "$file is not signed by $signer. Download blocked for safety."
  }
  return $path
}

function Install-Msi($path) {
  $p = Start-Process msiexec.exe -ArgumentList "/i", "`"$path`"", "/qn", "/norestart" -Wait -PassThru
  if ($p.ExitCode -notin 0, 3010) { Fail "installer $(Split-Path $path -Leaf) failed (code $($p.ExitCode))" }
}

function Refresh-Path { $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User") }

$settings = @{}
if (Test-Path (Join-Path $root ".env")) {
  Get-Content (Join-Path $root ".env") | Where-Object { $_ -match '^\s*([A-Z_]+)=(.*)$' } | ForEach-Object { $settings[$Matches[1]] = $Matches[2].Trim() }
}

# ---------------------------------------------------------------- 1. checks
Step "1/9 Checking this computer"
$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Fail "run SETUP.cmd and click Yes, so the setup gets administrator rights." }
$build = [int](Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion").CurrentBuild
if ($build -lt 22621) { Fail "Windows 11 version 22H2 or newer is needed (this is build $build). Run Windows Update first." }
$ramGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1)
if ($ramGb -lt 7) { Fail "at least 8 GB of memory is needed (this computer has $ramGb GB)." }
$freeGb = [math]::Round((Get-PSDrive C).Free / 1GB)
if ($freeGb -lt 10) { Fail "at least 10 GB free on disk C: is needed ($freeGb GB free)." }
$ethernet = Get-NetAdapter -Physical | Where-Object { $_.MediaType -eq "802.3" } | Select-Object -First 1
if (-not $ethernet) { Fail "no wired network (Ethernet) port found." }
if (-not (Test-Path (Join-Path $root ".env"))) { Fail "the .env settings file is missing from the package." }
Done "Windows build $build, $ramGb GB memory, $freeGb GB free, Ethernet port '$($ethernet.Name)' ($($ethernet.Status))"
if ($CheckOnly) { Write-Host "Check only: nothing was changed."; Stop-Transcript | Out-Null; exit 0 }

# ---------------------------------------------------------------- 2. Node.js
Step "2/9 Node.js (runs the AI app)"
Refresh-Path
if (Get-Command node -ErrorAction SilentlyContinue) { Done "already installed ($(node --version))" }
else {
  Install-Msi (Get-Installer "https://nodejs.org/dist/v24.18.0/node-v24.18.0-x64.msi" "node-v24.18.0-x64.msi" "OpenJS Foundation")
  Refresh-Path
  Done "installed $(node --version)"
}

# ---------------------------------------------------------------- 3. Linux (WSL)
Step "3/9 Linux support (WSL)"
$needRestart = $false
foreach ($feature in "VirtualMachinePlatform", "Microsoft-Windows-Subsystem-Linux") {
  if ((Get-WindowsOptionalFeature -Online -FeatureName $feature).State -ne "Enabled") {
    Enable-WindowsOptionalFeature -Online -FeatureName $feature -NoRestart -All | Out-Null
    $needRestart = $true
  }
}
# Windows' own WSL update can be blocked in Uzbekistan (HTTP 403), so install it from Microsoft's GitHub.
$wslVersion = (wsl.exe --version 2>$null | Out-String) -replace "`0", ""
if ($wslVersion -notmatch "(\d+)\.(\d+)\.(\d+)" -or [int]$Matches[1] -lt 3) {
  Install-Msi (Get-Installer "https://github.com/microsoft/WSL/releases/download/3.0.5/wsl.3.0.5.0.x64.msi" "wsl.3.0.5.0.x64.msi" "Microsoft Corporation")
  $needRestart = $true
}
if ($needRestart) {
  # Continue automatically after the restart.
  Set-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce" "DunyoTaxiSetup" "`"$(Join-Path $PSScriptRoot 'SETUP.cmd')`""
  Write-Host ""
  Write-Host "Linux support is installed. The computer must RESTART now." -ForegroundColor Yellow
  Write-Host "After the restart, log in: the setup continues by itself (click Yes again)."
  Stop-Transcript | Out-Null
  Read-Host "Press Enter to restart"
  Restart-Computer -Force
  exit 0
}
Done "WSL ready"

# ---------------------------------------------------------------- 4. Ubuntu
Step "4/9 Ubuntu (Linux system for the phone exchange)"
$distros = (wsl.exe -l -q 2>$null | Out-String) -replace "`0", ""
if ($distros -notmatch "(?m)^Ubuntu\s*$") {
  wsl.exe --install -d Ubuntu --web-download --no-launch
  $distros = (wsl.exe -l -q 2>$null | Out-String) -replace "`0", ""
  if ($distros -notmatch "(?m)^Ubuntu\s*$") {
    $launcher = Join-Path $env:LOCALAPPDATA "Microsoft\WindowsApps\ubuntu.exe"
    if (Test-Path $launcher) { & $launcher install --root }
  }
}
$check = (wsl.exe -d Ubuntu -u root -- sh -c "grep PRETTY_NAME /etc/os-release" 2>&1 | Out-String) -replace "`0", ""
if ($check -notmatch "Ubuntu") { Fail "Ubuntu doesn't start: $check" }
Done $check.Trim()

# ---------------------------------------------------------------- 5. the AI app
Step "5/9 The AI app"
Push-Location $root
npm ci --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Pop-Location; Fail "npm couldn't install the app's libraries (check the internet)." }
Pop-Location
Done "installed in $root"

# ---------------------------------------------------------------- 6. Asterisk
Step "6/9 Phone exchange (Asterisk)"
Push-Location $root
npm run laptop:asterisk
$asteriskOk = $LASTEXITCODE -eq 0
Pop-Location
if (-not $asteriskOk) { Fail "Asterisk setup failed (see the messages above)." }
Done "Asterisk installed"

# ---------------------------------------------------------------- 7. Uztelecom line
Step "7/9 Uztelecom line (cable to the IPTV/SIP port)"
& (Join-Path $root "deploy\laptop\office-setup.ps1") -Adapter $ethernet.Name

# ---------------------------------------------------------------- 8. remote access
Step "8/9 Remote access from Tashkent (Tailscale + SSH)"
$tailscale = "C:\Program Files\Tailscale\tailscale.exe"
if (-not (Test-Path $tailscale)) {
  Install-Msi (Get-Installer "https://pkgs.tailscale.com/stable/tailscale-setup-latest-amd64.msi" "tailscale-setup-latest-amd64.msi" "Tailscale")
  Start-Sleep -Seconds 5
}
$hostname = "dunyo-taxi-office"
if ($settings["TAILSCALE_AUTHKEY"]) { & $tailscale up --unattended --hostname $hostname --authkey $settings["TAILSCALE_AUTHKEY"] }
else {
  Write-Host "   No TAILSCALE_AUTHKEY in .env: open the link below and log in to your Tailscale account." -ForegroundColor Yellow
  & $tailscale up --unattended --hostname $hostname
}
# The dispatcher screen (port 3000) and SSH (port 22) only for devices in your Tailscale network.
Get-NetFirewallRule -Name "DunyoTaxi-*" -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -Name "DunyoTaxi-Web" -DisplayName "Dunyo Taxi: dispatcher screen (Tailscale only)" -Direction Inbound -Protocol TCP -LocalPort 3000 -RemoteAddress "100.64.0.0/10" -Action Allow | Out-Null
if ((Get-WindowsCapability -Online -Name "OpenSSH.Server*").State -ne "Installed") { Add-WindowsCapability -Online -Name "OpenSSH.Server~~~~0.0.1.0" | Out-Null }
Set-Service sshd -StartupType Automatic
Start-Service sshd
Get-NetFirewallRule -Name "OpenSSH-Server-In-TCP" -ErrorAction SilentlyContinue | Set-NetFirewallRule -RemoteAddress "100.64.0.0/10"
$adminKey = Join-Path $PSScriptRoot "admin_key.pub"
if (Test-Path $adminKey) {
  $keys = "C:\ProgramData\ssh\administrators_authorized_keys"
  Get-Content $adminKey | Add-Content $keys
  icacls $keys /inheritance:r /grant "Administrators:F" /grant "SYSTEM:F" | Out-Null
}
$remoteIp = (& $tailscale ip -4 2>$null | Select-Object -First 1)
Done "Tailscale address: $remoteIp"

# ---------------------------------------------------------------- 9. start
Step "9/9 Starting the AI operator"
Start-Process (Join-Path $root "deploy\laptop\start.cmd")
Start-Sleep -Seconds 15
try { $status = Invoke-RestMethod "http://localhost:3000/api/phone/status" -TimeoutSec 10 } catch { $status = $null }

Write-Host ""
Write-Host "==================== RESULT ====================" -ForegroundColor Cyan
if ($status) {
  Write-Host ("AI app:        running")
  Write-Host ("Phone exchange: " + ($(if ($status.asterisk) { "connected" } else { "NOT connected" })))
  Write-Host ("Speech:        " + ($(if ($status.speech) { "ready" } else { "no speech key yet" })))
} else { Write-Host "AI app: not answering yet. Restart the computer and log in." -ForegroundColor Yellow }
Write-Host "Send this to Tashkent:  http://$($remoteIp):3000   (computer: $env:COMPUTERNAME, user: $env:USERNAME)"
Write-Host "================================================" -ForegroundColor Cyan
Stop-Transcript | Out-Null
Read-Host "Setup finished. Press Enter to close"
