# Run once at the office, after plugging the laptop's Ethernet port into the Uztelecom line.
# Open PowerShell as administrator, then:
#   cd C:\Users\abdul\aiOp
#   powershell -ExecutionPolicy Bypass -File deploy\laptop\office-setup.ps1
# The gateway is found automatically. If Uztelecom gave you one, add: -Gateway <address>
param(
  [string]$Gateway = "",
  [string]$Adapter = "Ethernet",
  [int]$PrefixLength = 24
)
$ErrorActionPreference = "Stop"

$root = Resolve-Path (Join-Path $PSScriptRoot "..\..")
$settings = @{}
Get-Content (Join-Path $root ".env") | Where-Object { $_ -match '^\s*([A-Z_]+)=(.*)$' } | ForEach-Object { $settings[$Matches[1]] = $Matches[2].Trim() }
$localIp = $settings["SIP_LOCAL_IP"]
$sipServer = $settings["SIP_SERVER"]
if (-not $localIp -or -not $sipServer) { throw "Set SIP_LOCAL_IP and SIP_SERVER in .env first." }

Write-Host "1/5 Keeping the laptop awake while it's on the charger (lid can be closed)"
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /setacvalueindex SCHEME_CURRENT SUB_BUTTONS LIDACTION 0
powercfg /setactive SCHEME_CURRENT

Write-Host "2/5 Connecting the Ethernet port to Uztelecom ($localIp)"
$candidates = @()
if ($Gateway) { $candidates += $Gateway }
else {
  # Uztelecom's box may hand out settings by itself; if so, use the gateway it gives.
  Set-NetIPInterface -InterfaceAlias $Adapter -Dhcp Enabled
  Start-Sleep -Seconds 15
  $dhcpGateway = (Get-NetIPConfiguration -InterfaceAlias $Adapter).IPv4DefaultGateway.NextHop
  if ($dhcpGateway) { Write-Host "   Uztelecom's box suggested gateway $dhcpGateway"; $candidates += $dhcpGateway }
  $prefix = ($localIp -split "\.")[0..2] -join "."
  $candidates += "$prefix.1", "$prefix.254"
}
Set-NetIPInterface -InterfaceAlias $Adapter -Dhcp Disabled
Get-NetIPAddress -InterfaceAlias $Adapter -AddressFamily IPv4 -ErrorAction SilentlyContinue | Remove-NetIPAddress -Confirm:$false
Get-NetRoute -InterfaceAlias $Adapter -DestinationPrefix "0.0.0.0/0" -ErrorAction SilentlyContinue | Remove-NetRoute -Confirm:$false
New-NetIPAddress -InterfaceAlias $Adapter -IPAddress $localIp -PrefixLength $PrefixLength | Out-Null
# No default gateway on this port: the internet stays on Wi-Fi. Only the SIP server goes through the cable.
$found = $null
foreach ($gw in ($candidates | Select-Object -Unique)) {
  Get-NetRoute -DestinationPrefix "$sipServer/32" -ErrorAction SilentlyContinue | Remove-NetRoute -Confirm:$false
  New-NetRoute -DestinationPrefix "$sipServer/32" -InterfaceAlias $Adapter -NextHop $gw | Out-Null
  Write-Host "   trying gateway $gw ..."
  if (Test-Connection $sipServer -Count 2 -Quiet) { $found = $gw; break }
}
if ($found) { $Gateway = $found; Write-Host "   OK: gateway $Gateway reaches Uztelecom." -ForegroundColor Green }
else { $Gateway = $candidates[-1]; Write-Warning "No gateway reached $sipServer. Check the cable and the port, or ask Uztelecom for the gateway and run again with -Gateway <address>." }

Write-Host "3/5 Letting Ubuntu use the laptop's network directly (mirrored mode)"
$wslConfig = Join-Path $env:USERPROFILE ".wslconfig"
if (-not (Test-Path $wslConfig)) {
  "[wsl2]`r`nnetworkingMode=mirrored`r`n" | Set-Content -Path $wslConfig -Encoding ascii
} elseif (-not (Select-String -Path $wslConfig -Pattern "networkingMode" -Quiet)) {
  Write-Warning "$wslConfig already exists. Add 'networkingMode=mirrored' under [wsl2] in it yourself."
}

Write-Host "4/5 Letting Uztelecom's calls through the firewall (only from 10.x addresses)"
$wslVm = "{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}" # Microsoft's id for WSL in the Hyper-V firewall
Get-NetFirewallHyperVRule -ErrorAction SilentlyContinue | Where-Object { $_.Name -like "DunyoTaxi-*" } | Remove-NetFirewallHyperVRule
New-NetFirewallHyperVRule -Name "DunyoTaxi-SIP" -DisplayName "Dunyo Taxi: Uztelecom SIP" -Direction Inbound -VMCreatorId $wslVm -Protocol UDP -LocalPorts 5060 -RemoteAddresses "10.0.0.0/8" | Out-Null
New-NetFirewallHyperVRule -Name "DunyoTaxi-RTP" -DisplayName "Dunyo Taxi: call audio" -Direction Inbound -VMCreatorId $wslVm -Protocol UDP -LocalPorts "10000-10200" -RemoteAddresses "10.0.0.0/8" | Out-Null

Write-Host "5/5 Starting the AI operator automatically when you log in"
$action = New-ScheduledTaskAction -Execute (Join-Path $root "deploy\laptop\start.cmd")
$trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$taskSettings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName "Dunyo Taxi AI" -Action $action -Trigger $trigger -Settings $taskSettings -Force | Out-Null

wsl.exe --shutdown # Ubuntu picks up the network change on its next start
Write-Host ""
Write-Host "Done. Checking that the laptop can reach Uztelecom ($sipServer):"
if (Test-Connection $sipServer -Count 2 -Quiet) { Write-Host "OK: Uztelecom answers." -ForegroundColor Green }
else { Write-Host "No answer from $sipServer. Check the cable, the gateway ($Gateway) and the port with Uztelecom." -ForegroundColor Yellow }
Write-Host "Log out and back in (or run deploy\laptop\start.cmd) to start the AI operator."
