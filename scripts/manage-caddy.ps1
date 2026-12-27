param(
  [ValidateSet('menu', 'setup', 'external-proxy', 'disable', 'status', 'current-domain', 'help')]
  [string]$Action = 'menu',
  [Alias('Domain')]
  [string]$DomainArg = '',
  [Alias('Port')]
  [string]$PortArg = '',
  [ValidateSet('all', 'caddy', 'nginx', 'traefik')]
  [string]$ProxyType = 'all',
  [switch]$Yes,
  [switch]$Force,
  [switch]$Quiet,
  [switch]$NoHttp3
)

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$FccDir = if ($env:FCC_ROOT_DIR) { $env:FCC_ROOT_DIR } else { Split-Path -Parent $ScriptDir }
$CaddyDir = Join-Path $FccDir 'caddy'
$CaddyExeLocal = Join-Path $CaddyDir 'caddy.exe'
$CaddyfilePath = Join-Path $CaddyDir 'Caddyfile'
$NssmExe = Join-Path $ScriptDir 'nssm\nssm.exe'
$CaddyServiceName = 'FactorioControlCenterCaddy'
$FccServiceName = 'FactorioControlCenter'
$EnvFile = Join-Path $FccDir '.env'
$LogsDir = Join-Path $FccDir 'logs'
$NonInteractive = [bool]($Yes -or $Force -or $Quiet)

function Write-Info([string]$Message, [ConsoleColor]$Color) {
  if ($Quiet) { return }
  if ($PSBoundParameters.ContainsKey('Color')) {
    Write-Host $Message -ForegroundColor $Color
  } else {
    Write-Host $Message
  }
}

function Show-Usage {
  Write-Host ''
  Write-Host 'Factorio Control Center - HTTPS / Domain & Reverse Proxy'
  Write-Host ''
  Write-Host 'Usage:'
  Write-Host '  manage-caddy.ps1 -Action menu'
  Write-Host '  manage-caddy.ps1 -Action setup -Domain <domain> [-Yes] [-Force] [-Quiet] [-NoHttp3]'
  Write-Host '  manage-caddy.ps1 -Action external-proxy -Domain <domain|url> [-Port <port>] [-ProxyType all|caddy|nginx|traefik] [-Yes] [-Quiet]'
  Write-Host '  manage-caddy.ps1 -Action disable [-Yes] [-Force] [-Quiet]'
  Write-Host '  manage-caddy.ps1 -Action status'
  Write-Host '  manage-caddy.ps1 -Action current-domain'
  Write-Host ''
  Write-Host 'Flags:'
  Write-Host '  -Yes        Skip interactive confirmation prompts'
  Write-Host '  -Force      Skip confirmation prompts and ignore DNS mismatch warnings'
  Write-Host '  -Quiet      Non-interactive mode with minimal output'
  Write-Host '  -NoHttp3    Do not open Windows Firewall port 443/UDP'
  Write-Host '  -Port       Local loopback port for external-proxy mode (default: current or next free >= 8080)'
  Write-Host '  -ProxyType  Snippet target for external-proxy mode: all, caddy, nginx, traefik'
  Write-Host ''
}

function Test-IsAdmin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Assert-Admin {
  if (-not (Test-IsAdmin)) {
    Write-Host 'ERROR: Administrator privileges are required. Right-click Start.bat -> Run as administrator.' -ForegroundColor Red
    return $false
  }
  return $true
}

function Resolve-NodeExe {
  if ($env:FCC_NODE_EXE -and (Test-Path $env:FCC_NODE_EXE)) {
    return $env:FCC_NODE_EXE
  }
  $bundled = Join-Path $FccDir 'runtime\node.exe'
  if (Test-Path $bundled) {
    return $bundled
  }
  return 'node'
}

function Read-FccPort {
  $env:FCC_ROOT_DIR = $FccDir
  $port = '8080'
  try {
    $nodeExe = Resolve-NodeExe
    $out = & $nodeExe (Join-Path $ScriptDir 'read-bind-port.mjs') 2>$null
    if ($out -match '^\d+$') {
      $n = [int]$out
      if ($n -ge 1 -and $n -le 65535) { $port = [string]$n }
    }
  } catch {}
  return $port
}

function Get-CurrentDomain {
  if (-not (Test-Path $CaddyfilePath)) { return '' }
  $line = Get-Content -Path $CaddyfilePath -ErrorAction SilentlyContinue | Where-Object { $_ -match '^# Domain:\s*(.+)$' } | Select-Object -First 1
  if ($line -and $line -match '^# Domain:\s*(.+)$') {
    return $Matches[1].Trim()
  }
  return ''
}

function Format-Domain([string]$Raw) {
  if (-not $Raw) { return '' }
  $d = $Raw.Trim().ToLowerInvariant()
  $d = $d -replace '^https?://', ''
  $d = $d -replace '/.*$', ''
  $d = $d -replace ':.*$', ''
  return $d.Trim()
}

function Resolve-PublicEndpoint([string]$Raw) {
  $trimmed = ($Raw -as [string]).Trim()
  if (-not $trimmed) { return $null }
  $candidate = if ($trimmed -match '^https?://') { $trimmed } else { "https://$trimmed" }
  $uri = $null
  if (-not [System.Uri]::TryCreate($candidate, [System.UriKind]::Absolute, [ref]$uri)) {
    return $null
  }
  if ($uri.Scheme -ne 'http' -and $uri.Scheme -ne 'https') { return $null }
  $hostName = $uri.Host.ToLowerInvariant()
  if (-not $hostName) { return $null }
  $port = if ($uri.IsDefaultPort) {
    if ($uri.Scheme -eq 'https') { '443' } else { '80' }
  } else {
    [string]$uri.Port
  }
  $displayUrl = if (($uri.Scheme -eq 'https' -and $port -eq '443') -or ($uri.Scheme -eq 'http' -and $port -eq '80')) {
    "$($uri.Scheme)://$hostName/"
  } else {
    "$($uri.Scheme)://$hostName`:$port/"
  }
  return @{
    Scheme = $uri.Scheme
    Host = $hostName
    Port = $port
    DisplayUrl = $displayUrl
  }
}

function Test-ValidDomain([string]$Domain) {
  return $Domain -match '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$'
}

function Set-EnvVar([string]$Key, [string]$Value) {
  $lines = @()
  if (Test-Path $EnvFile) {
    $lines = @(Get-Content -Path $EnvFile -Encoding UTF8 | Where-Object { $_ -notmatch "^$([Regex]::Escape($Key))=" })
  }
  if ($Value) {
    $lines += "${Key}=${Value}"
  }
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($EnvFile, (($lines -join "`r`n") + "`r`n"), $utf8NoBom)
}

function Find-CaddyExe {
  $cmd = Get-Command caddy -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) {
    return $cmd.Source
  }
  if (Test-Path $CaddyExeLocal) {
    return $CaddyExeLocal
  }
  return ''
}

function Install-CaddyIfNeeded {
  $existing = Find-CaddyExe
  if ($existing) {
    return $existing
  }

  Write-Info 'Caddy not found. Downloading latest Windows release...'
  New-Item -ItemType Directory -Path $CaddyDir -Force | Out-Null

  $release = Invoke-RestMethod -Uri 'https://api.github.com/repos/caddyserver/caddy/releases/latest' -Headers @{ 'User-Agent' = 'Factorio-Control-Center' } -TimeoutSec 20
  $asset = $release.assets | Where-Object { $_.name -match 'windows_amd64\.zip$' } | Select-Object -First 1
  if (-not $asset -or -not $asset.browser_download_url) {
    throw 'Could not locate Windows amd64 Caddy release asset on GitHub.'
  }

  $tmpZip = Join-Path $env:TEMP ("fcc-caddy-$([guid]::NewGuid().ToString('N')).zip")
  $tmpExtract = Join-Path $env:TEMP ("fcc-caddy-$([guid]::NewGuid().ToString('N'))")
  try {
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $tmpZip -UseBasicParsing -TimeoutSec 120
    Expand-Archive -Path $tmpZip -DestinationPath $tmpExtract -Force
    $exe = Get-ChildItem -Path $tmpExtract -Filter 'caddy.exe' -Recurse | Select-Object -First 1
    if (-not $exe) {
      throw 'caddy.exe not found inside downloaded archive.'
    }
    Copy-Item -Path $exe.FullName -Destination $CaddyExeLocal -Force
  } finally {
    Remove-Item -Path $tmpZip -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $tmpExtract -Recurse -Force -ErrorAction SilentlyContinue
  }

  Write-Info "Installed Caddy to $CaddyExeLocal"
  return $CaddyExeLocal
}

function Get-ManagedCaddyPid {
  try {
    $svc = Get-CimInstance -ClassName Win32_Service -Filter "Name='$CaddyServiceName'" -ErrorAction SilentlyContinue
    if ($svc -and $svc.ProcessId -and ([int]$svc.ProcessId -gt 0)) {
      return [int]$svc.ProcessId
    }
  } catch {}
  return 0
}

function Test-IsManagedCaddyProcess([int]$ProcessId) {
  if ($ProcessId -le 0) { return $false }
  $managedPid = Get-ManagedCaddyPid
  if ($managedPid -gt 0 -and $ProcessId -eq $managedPid) {
    return $true
  }
  try {
    $proc = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
    if ($proc -and $proc.CommandLine -and $proc.CommandLine.IndexOf($CaddyfilePath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
      return $true
    }
  } catch {}
  return $false
}

function Test-IsFccNodeProcess([int]$ProcessId) {
  if ($ProcessId -le 0) { return $false }
  try {
    $proc = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=$ProcessId" -ErrorAction SilentlyContinue
    if ($proc -and $proc.Name -ieq 'node.exe' -and $proc.CommandLine) {
      if ($proc.CommandLine -match 'dist[/\\]main' -or $proc.CommandLine.IndexOf($FccDir, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) {
        return $true
      }
    }
  } catch {}
  return $false
}

function Find-AvailableBackendPort([string]$PreferredPort) {
  $startPort = 8080
  if ($PreferredPort -match '^\d+$') {
    $parsed = [int]$PreferredPort
    if ($parsed -ge 1 -and $parsed -le 65535 -and $parsed -ne 80 -and $parsed -ne 443) {
      $startPort = $parsed
    }
  }

  for ($candidate = $startPort; $candidate -le ($startPort + 50) -and $candidate -le 65535; $candidate++) {
    if ($candidate -eq 80 -or $candidate -eq 443) { continue }
    $listeners = @(Get-NetTCPConnection -LocalPort $candidate -State Listen -ErrorAction SilentlyContinue)
    $busyByOther = $false
    foreach ($conn in $listeners) {
      if ($conn.OwningProcess -eq 0) { continue }
      if (-not (Test-IsFccNodeProcess ([int]$conn.OwningProcess))) {
        $busyByOther = $true
        break
      }
    }
    if (-not $busyByOther) {
      return [string]$candidate
    }
  }
  return [string]$startPort
}

function Test-Ports80And443([string]$BackendPort) {
  foreach ($port in @(80, 443)) {
    $listeners = @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
    foreach ($conn in $listeners) {
      if ($conn.OwningProcess -eq 0) { continue }
      $owningPid = [int]$conn.OwningProcess
      $procName = ''
      try { $procName = (Get-Process -Id $owningPid -ErrorAction SilentlyContinue).ProcessName } catch {}
      if ($procName -ieq 'caddy' -and (Test-IsManagedCaddyProcess $owningPid)) { continue }
      if ($procName -ieq 'node' -and $BackendPort -eq [string]$port -and (Test-IsFccNodeProcess $owningPid)) { continue }
      Write-Host "ERROR: Port $port is already in use by '$procName' (PID $owningPid)." -ForegroundColor Red
      if ($procName -ieq 'caddy') {
        Write-Host 'An external Caddy instance is already running on ports 80/443.'
        Write-Host 'Use External Reverse Proxy mode instead so FCC binds to 127.0.0.1 and prints a snippet for your existing Caddy:'
        Write-Host '  Start.bat caddy external-proxy <your-domain> --proxy caddy'
      } else {
        Write-Host 'Stop the conflicting service, or use External Reverse Proxy mode (menu option 2 / external-proxy).'
      }
      return $false
    }
  }
  return $true
}

function Test-IpInCidr([string]$IpStr, [string]$Cidr) {
  $parts = $Cidr.Split('/')
  if ($parts.Count -ne 2) { return $false }
  $ip = [System.Net.IPAddress]::Parse($IpStr).GetAddressBytes()
  $net = [System.Net.IPAddress]::Parse($parts[0]).GetAddressBytes()
  [Array]::Reverse($ip)
  [Array]::Reverse($net)
  $ipInt = [BitConverter]::ToUInt32($ip, 0)
  $netInt = [BitConverter]::ToUInt32($net, 0)
  $prefix = [int]$parts[1]
  $mask = if ($prefix -eq 0) { [uint32]0 } else { ([uint32]::MaxValue) -shl (32 - $prefix) }
  return (($ipInt -band $mask) -eq ($netInt -band $mask))
}

function Test-DomainDns([string]$Domain) {
  $serverIp = ''
  foreach ($url in @('https://api.ipify.org', 'https://ifconfig.me/ip')) {
    try {
      $resp = (Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 5).Content.Trim()
      if ($resp -match '^\d+\.\d+\.\d+\.\d+$') {
        $serverIp = $resp
        break
      }
    } catch {}
  }
  if (-not $serverIp) { return $true }

  $domainIps = @()
  try {
    $domainIps = @([System.Net.Dns]::GetHostAddresses($Domain) | Where-Object { $_.AddressFamily -eq 'InterNetwork' } | ForEach-Object { $_.IPAddressToString })
  } catch {}

  if ($domainIps -contains $serverIp) {
    Write-Info "DNS verified: $Domain -> $serverIp"
    return $true
  }

  if ($domainIps.Count -gt 0) {
    try {
      $cfRanges = (Invoke-WebRequest -Uri 'https://www.cloudflare.com/ips-v4' -UseBasicParsing -TimeoutSec 5).Content -split "`n"
      foreach ($dip in $domainIps) {
        foreach ($cidr in $cfRanges) {
          $c = $cidr.Trim()
          if ($c -and (Test-IpInCidr $dip $c)) {
            Write-Info "DNS verified: $Domain is proxied through Cloudflare ($dip)."
            return $true
          }
        }
      }
    } catch {}
  }

  $shown = if ($domainIps.Count -gt 0) { $domainIps -join ', ' } else { '<none>' }
  if ($Force -or $Yes) {
    Write-Info "WARNING: $Domain resolves to '$shown' (server public IP: $serverIp). Continuing due to -Force/-Yes." Yellow
    return $true
  }
  if ($Quiet) {
    Write-Host "ERROR: $Domain resolves to '$shown' (server public IP: $serverIp). Re-run with -Force to override." -ForegroundColor Red
    return $false
  }

  Write-Host "WARNING: $Domain resolves to '$shown' (server public IP: $serverIp)." -ForegroundColor Yellow
  Write-Host "Let's Encrypt certificates require DNS A record to point to this server (and ports 80/443 forwarded if behind NAT)."
  $confirm = Read-Host 'Continue anyway? [y/N]'
  return ($confirm -match '^[Yy]$')
}

function Get-FirewallRuleNames {
  return @(
    'FCC Caddy HTTP (80)',
    'FCC Caddy HTTPS (443 TCP)',
    'FCC Caddy HTTP/3 (443 UDP)'
  )
}

function Open-FirewallPorts {
  $rules = @(
    @{ Name = 'FCC Caddy HTTP (80)'; Proto = 'TCP'; Port = '80' },
    @{ Name = 'FCC Caddy HTTPS (443 TCP)'; Proto = 'TCP'; Port = '443' }
  )
  if (-not $NoHttp3) {
    $rules += @{ Name = 'FCC Caddy HTTP/3 (443 UDP)'; Proto = 'UDP'; Port = '443' }
  } else {
    & netsh advfirewall firewall delete rule name="FCC Caddy HTTP/3 (443 UDP)" >$null 2>&1
  }
  foreach ($r in $rules) {
    & netsh advfirewall firewall delete rule name="$($r.Name)" >$null 2>&1
    & netsh advfirewall firewall add rule name="$($r.Name)" dir=in action=allow protocol=$($r.Proto) localport=$($r.Port) >$null 2>&1
  }
  if ($NoHttp3) {
    Write-Info 'Configured Windows Firewall rules for ports 80/TCP and 443/TCP.'
  } else {
    Write-Info 'Configured Windows Firewall rules for ports 80/TCP, 443/TCP, and 443/UDP.'
  }
}

function Remove-FirewallPorts {
  foreach ($ruleName in (Get-FirewallRuleNames)) {
    & netsh advfirewall firewall delete rule name="$ruleName" >$null 2>&1
  }
  Write-Info 'Removed FCC Caddy Windows Firewall rules.'
}

function Restart-FccServiceIfRunning {
  $svc = Get-Service -Name $FccServiceName -ErrorAction SilentlyContinue
  if ($svc -and $svc.Status -eq 'Running') {
    if (-not (Test-IsAdmin)) {
      Write-Info "NOTE: Restart $FccServiceName service as Administrator to apply the updated .env settings." Yellow
      return
    }
    Write-Info "Restarting $FccServiceName service to apply network bind..."
    Restart-Service -Name $FccServiceName -Force
  }
}

function Remove-ManagedCaddyService {
  $svc = Get-Service -Name $CaddyServiceName -ErrorAction SilentlyContinue
  if ($svc) {
    if (Test-Path $NssmExe) {
      & $NssmExe stop $CaddyServiceName >$null 2>&1
      & $NssmExe remove $CaddyServiceName confirm >$null 2>&1
    } else {
      Stop-Service -Name $CaddyServiceName -Force -ErrorAction SilentlyContinue
      & sc.exe delete $CaddyServiceName >$null 2>&1
    }
  }
  Remove-Item -Path $CaddyfilePath -Force -ErrorAction SilentlyContinue
}

function Start-OrReloadCaddyService([string]$CaddyExe) {
  if (-not (Test-Path $NssmExe)) {
    throw "NSSM not found at $NssmExe. Reinstall from a Windows release archive."
  }
  New-Item -ItemType Directory -Path $LogsDir -Force | Out-Null

  $svc = Get-Service -Name $CaddyServiceName -ErrorAction SilentlyContinue
  if ($svc) {
    if ($svc.Status -eq 'Running') {
      try {
        & $CaddyExe reload --config $CaddyfilePath --adapter caddyfile --force 2>$null
        if ($LASTEXITCODE -eq 0) { return }
      } catch {}
      Restart-Service -Name $CaddyServiceName -Force
      return
    }
    Start-Service -Name $CaddyServiceName
    return
  }

  $caddyArgs = "run --config `"$CaddyfilePath`" --adapter caddyfile"
  & $NssmExe install $CaddyServiceName $CaddyExe $caddyArgs | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Failed to install Caddy Windows service via NSSM.' }
  & $NssmExe set $CaddyServiceName AppDirectory $CaddyDir | Out-Null
  & $NssmExe set $CaddyServiceName DisplayName 'Factorio Control Center Caddy' | Out-Null
  & $NssmExe set $CaddyServiceName Description 'HTTPS reverse proxy for Factorio Control Center' | Out-Null
  & $NssmExe set $CaddyServiceName Start SERVICE_AUTO_START | Out-Null
  & $NssmExe set $CaddyServiceName AppStdout (Join-Path $LogsDir 'caddy.log') | Out-Null
  & $NssmExe set $CaddyServiceName AppStderr (Join-Path $LogsDir 'caddy.err.log') | Out-Null
  & $NssmExe set $CaddyServiceName AppRotateFiles 1 | Out-Null
  & $NssmExe set $CaddyServiceName AppRotateOnline 1 | Out-Null
  & $NssmExe set $CaddyServiceName AppRotateBytes 5242880 | Out-Null
  & $NssmExe start $CaddyServiceName | Out-Null
}

function Write-ExternalProxySnippets([string]$HostName, [string]$BackendPort, [string]$TargetProxy) {
  if ($TargetProxy -eq 'all' -or $TargetProxy -eq 'caddy') {
    Write-Host ''
    Write-Host '--- Caddy (Caddyfile) ---' -ForegroundColor Cyan
    Write-Host @"
$HostName {
    encode zstd gzip
    reverse_proxy 127.0.0.1:$BackendPort {
        header_up X-Real-IP {remote_host}
        flush_interval -1
    }
}
"@
  }

  if ($TargetProxy -eq 'all' -or $TargetProxy -eq 'nginx') {
    Write-Host ''
    Write-Host '--- Nginx ---' -ForegroundColor Cyan
    Write-Host @"
server {
    listen 443 ssl http2;
    server_name $HostName;

    # ssl_certificate     /path/to/fullchain.pem;
    # ssl_certificate_key /path/to/privkey.pem;

    client_max_body_size 512M;

    location / {
        proxy_pass http://127.0.0.1:$BackendPort;
        proxy_http_version 1.1;
        proxy_set_header Host `$host;
        proxy_set_header X-Real-IP `$remote_addr;
        proxy_set_header X-Forwarded-For `$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto `$scheme;
        # WebSocket (Socket.IO)
        proxy_set_header Upgrade `$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 3600s;
        proxy_buffering off;
    }
}
"@
  }

  if ($TargetProxy -eq 'all' -or $TargetProxy -eq 'traefik') {
    Write-Host ''
    Write-Host '--- Traefik (dynamic YAML) ---' -ForegroundColor Cyan
    Write-Host @"
http:
  routers:
    fcc:
      rule: "Host(``$HostName``)"
      entryPoints:
        - websecure
      tls:
        certResolver: letsencrypt
      service: fcc
  services:
    fcc:
      loadBalancer:
        servers:
          - url: "http://127.0.0.1:$BackendPort"
"@
  }

  Write-Host ''
  Write-Host 'Notes:' -ForegroundColor Yellow
  Write-Host '  - WebSocket (Socket.IO): keep Upgrade/Connection enabled (automatic in Caddy & Traefik; explicit in Nginx).'
  Write-Host '  - Factorio game port: UDP 34197 (or your instance game port) bypasses HTTP reverse proxies - forward UDP directly on your router/firewall.'
  Write-Host ''
}

function Set-ExternalProxy([string]$InputDomain, [string]$InputPort, [string]$TargetProxy) {
  if (-not $InputDomain) {
    if ($NonInteractive) {
      Write-Host 'ERROR: Public domain or URL is required in non-interactive mode (pass -Domain <domain|url>).' -ForegroundColor Red
      return $false
    }
    $InputDomain = Read-Host 'Enter public domain or URL (e.g. https://panel.example.com)'
  }

  $endpoint = Resolve-PublicEndpoint $InputDomain
  if (-not $endpoint) {
    Write-Host "ERROR: '$InputDomain' is not a valid domain or HTTP(S) URL." -ForegroundColor Red
    return $false
  }

  $currentPort = Read-FccPort
  $selectedPort = ''
  if ($InputPort) {
    if ($InputPort -notmatch '^\d+$' -or [int]$InputPort -lt 1 -or [int]$InputPort -gt 65535) {
      Write-Host "ERROR: Invalid local port '$InputPort' (must be 1..65535)." -ForegroundColor Red
      return $false
    }
    $selectedPort = [string]([int]$InputPort)
  } else {
    $selectedPort = Find-AvailableBackendPort $currentPort
  }

  $managedSvc = Get-Service -Name $CaddyServiceName -ErrorAction SilentlyContinue
  if ($managedSvc -or (Test-Path $CaddyfilePath)) {
    if (Test-IsAdmin) {
      Write-Info 'Disabling FCC-managed Caddy service so your external reverse proxy owns ports 80/443...'
      Remove-ManagedCaddyService
      Remove-FirewallPorts
    } else {
      Write-Info "NOTE: Managed $CaddyServiceName service exists; run disable as Administrator if it is still running." Yellow
    }
  }

  Set-EnvVar 'HOST' '127.0.0.1'
  Set-EnvVar 'PORT' $selectedPort
  Set-EnvVar 'PUBLIC_URL' ($endpoint.DisplayUrl.TrimEnd('/'))
  Set-EnvVar 'PUBLIC_HOST' $endpoint.Host
  Set-EnvVar 'PUBLIC_PORT' $endpoint.Port
  Set-EnvVar 'TLS_ENABLED' ''

  Restart-FccServiceIfRunning

  Write-Info ''
  Write-Info 'External reverse proxy mode configured!' Green
  Write-Info "  Public URL:    $($endpoint.DisplayUrl)"
  Write-Info "  Internal bind: 127.0.0.1:$selectedPort"

  if (-not $Quiet) {
    Write-ExternalProxySnippets $endpoint.Host $selectedPort $TargetProxy
  }
  return $true
}

function Enable-Https([string]$InputDomain) {
  if (-not (Assert-Admin)) { return $false }

  if (-not $InputDomain) {
    if ($NonInteractive) {
      Write-Host 'ERROR: Domain is required in non-interactive mode (pass -Domain <domain>).' -ForegroundColor Red
      return $false
    }
    $cur = Get-CurrentDomain
    if ($cur) {
      $InputDomain = Read-Host "Enter domain for HTTPS (current: $cur)"
    } else {
      $InputDomain = Read-Host 'Enter domain for HTTPS (e.g. panel.example.com)'
    }
  }

  $domain = Format-Domain $InputDomain
  if (-not $domain) {
    Write-Info 'No domain entered. Cancelled.'
    return $false
  }
  if (-not (Test-ValidDomain $domain)) {
    Write-Host "ERROR: '$domain' is not a valid domain name (IP addresses cannot obtain Let's Encrypt certificates)." -ForegroundColor Red
    return $false
  }

  $backendPort = Read-FccPort
  if (-not (Test-Ports80And443 $backendPort)) { return $false }
  if (-not (Test-DomainDns $domain)) { return $false }

  if ($backendPort -eq '80' -or $backendPort -eq '443') {
    Write-Info "Switching internal panel port from $backendPort to 8080 so Caddy can bind 80/443..."
    Set-EnvVar 'PORT' '8080'
    $backendPort = '8080'
  }

  $caddyExe = Install-CaddyIfNeeded
  New-Item -ItemType Directory -Path $CaddyDir -Force | Out-Null

  $caddyfileContent = @"
# Managed by Factorio Control Center
# Domain: $domain
$domain {
    encode zstd gzip
    reverse_proxy 127.0.0.1:$backendPort {
        header_up X-Real-IP {remote_host}
        flush_interval -1
    }
}
"@
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText($CaddyfilePath, ($caddyfileContent -replace "`r?`n", "`r`n"), $utf8NoBom)

  & $caddyExe validate --config $CaddyfilePath --adapter caddyfile | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw 'Caddyfile validation failed.'
  }

  Set-EnvVar 'HOST' '127.0.0.1'
  Set-EnvVar 'PORT' $backendPort
  Set-EnvVar 'PUBLIC_URL' "https://$domain"
  Set-EnvVar 'PUBLIC_HOST' $domain
  Set-EnvVar 'PUBLIC_PORT' '443'
  Set-EnvVar 'TLS_ENABLED' ''

  Open-FirewallPorts
  Start-OrReloadCaddyService $caddyExe
  Restart-FccServiceIfRunning

  Write-Info ''
  Write-Info 'HTTPS enabled via Caddy!' Green
  Write-Info "  Public URL:    https://$domain/"
  Write-Info "  Internal bind: 127.0.0.1:$backendPort"
  Write-Info ''
  return $true
}

function Disable-Https {
  if (-not (Assert-Admin)) { return $false }
  $cur = Get-CurrentDomain
  $svc = Get-Service -Name $CaddyServiceName -ErrorAction SilentlyContinue
  if (-not $cur -and -not (Test-Path $CaddyfilePath) -and -not $svc) {
    Write-Info 'Caddy HTTPS is not currently configured for Factorio Control Center.'
    return $true
  }

  if (-not $NonInteractive) {
    $suffix = if ($cur) { " for $cur" } else { '' }
    $confirm = Read-Host "Disable Caddy HTTPS$suffix and expose panel directly on 0.0.0.0? [y/N]"
    if ($confirm -notmatch '^[Yy]$') {
      Write-Info 'Cancelled.'
      return $false
    }
  }

  Remove-ManagedCaddyService
  Remove-FirewallPorts
  Set-EnvVar 'HOST' ''
  if ((Read-FccPort) -eq '8080') {
    Set-EnvVar 'PORT' ''
  }
  Restart-FccServiceIfRunning

  $backendPort = Read-FccPort
  Write-Info "HTTPS disabled. Panel listens on http://0.0.0.0:$backendPort/"
  return $true
}

function Show-Status {
  $cur = Get-CurrentDomain
  $backendPort = Read-FccPort
  Write-Host ''
  if ($cur) {
    Write-Host "FCC HTTPS domain: https://$cur/ -> 127.0.0.1:$backendPort"
  } else {
    Write-Host "FCC HTTPS domain: not configured (managed Caddy disabled; panel port $backendPort)"
  }
  Write-Host ''

  $svc = Get-Service -Name $CaddyServiceName -ErrorAction SilentlyContinue
  if ($svc) {
    Write-Host "Service: $($svc.Name) ($($svc.Status))"
  } else {
    Write-Host "Service: $CaddyServiceName (not installed)"
  }

  $errLog = Join-Path $LogsDir 'caddy.err.log'
  if (Test-Path $errLog) {
    Write-Host ''
    Write-Host 'Recent Caddy log:'
    Get-Content -Path $errLog -Tail 12 -ErrorAction SilentlyContinue
  }
}

function Show-Menu {
  while ($true) {
    $cur = Get-CurrentDomain
    $backendPort = Read-FccPort
    Clear-Host
    Write-Host ''
    Write-Host ' Factorio Control Center - HTTPS / Domain & Reverse Proxy'
    Write-Host ' --------------------------------------------------------'
    if ($cur) {
      Write-Host " Status: Managed Caddy -> https://$cur/ (local 127.0.0.1:$backendPort)"
    } else {
      Write-Host " Status: Managed Caddy disabled (panel port $backendPort)"
    }
    Write-Host ''
    Write-Host '  1. Enable / Change domain (managed Caddy + Let''s Encrypt)'
    Write-Host '  2. External reverse proxy (Caddy / Nginx / Traefik)'
    Write-Host '  3. Disable managed Caddy HTTPS (revert to direct HTTP)'
    Write-Host '  4. Caddy service & status'
    Write-Host '  5. Back'
    Write-Host ''
    $choice = Read-Host 'Choose [1-5]'
    switch ($choice) {
      '1' {
        Write-Host ''
        try { [void](Enable-Https '') } catch { Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red }
        [void](Read-Host 'Press Enter')
      }
      '2' {
        Write-Host ''
        try { [void](Set-ExternalProxy '' '' 'all') } catch { Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red }
        [void](Read-Host 'Press Enter')
      }
      '3' {
        Write-Host ''
        try { [void](Disable-Https) } catch { Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red }
        [void](Read-Host 'Press Enter')
      }
      '4' {
        Show-Status
        Write-Host ''
        [void](Read-Host 'Press Enter')
      }
      '5' { return }
    }
  }
}

switch ($Action) {
  'help' { Show-Usage; exit 0 }
  'menu' { Show-Menu }
  'setup' {
    if (-not (Enable-Https $DomainArg)) { exit 1 }
  }
  'external-proxy' {
    if (-not (Set-ExternalProxy $DomainArg $PortArg $ProxyType)) { exit 1 }
  }
  'disable' {
    if (-not (Disable-Https)) { exit 1 }
  }
  'status' { Show-Status }
  'current-domain' { Write-Output (Get-CurrentDomain) }
}
