param(
  [Parameter(Mandatory = $true)]
  [string] $LocalAddress,
  [string[]] $AllowedNetworks = @('172.18.150.0/23','172.18.126.0/23','10.10.70.0/24','10.10.40.0/24','10.10.60.0/24','10.10.50.0/24')
)

$ErrorActionPreference = 'Stop'
$parsed = $null
if (-not [System.Net.IPAddress]::TryParse($LocalAddress, [ref] $parsed) -or
    $parsed.AddressFamily -ne [System.Net.Sockets.AddressFamily]::InterNetwork) {
  throw 'Indique una dirección IPv4 local válida.'
}
if (-not (Get-NetIPAddress -AddressFamily IPv4 -IPAddress $LocalAddress -ErrorAction SilentlyContinue)) {
  throw 'La dirección indicada no pertenece a este equipo.'
}
$rule = Get-NetFirewallRule -Name 'Finesa-Firmas-LAN'
$port = $rule | Get-NetFirewallPortFilter
if ($rule.Direction -ne 'Inbound' -or $rule.Action -ne 'Allow' -or
    $port.Protocol -ne 'TCP' -or $port.LocalPort -ne '8080') {
  throw 'La regla existente no coincide con el servicio de firmas; no se modifica.'
}

# Mantiene perfil, protocolo y puerto. Limita los orígenes a los segmentos autorizados.
foreach ($network in $AllowedNetworks) {
  $parts = $network.Split('/')
  $networkIp = $null
  $prefix = 0
  if ($parts.Length -ne 2 -or -not [Net.IPAddress]::TryParse($parts[0], [ref] $networkIp) -or
      $networkIp.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork -or
      -not [int]::TryParse($parts[1], [ref] $prefix) -or $prefix -lt 1 -or $prefix -gt 32) {
    throw 'La lista de redes contiene un segmento IPv4 inválido.'
  }
}
Set-NetFirewallRule -Name $rule.Name -LocalAddress $LocalAddress -RemoteAddress $AllowedNetworks -ErrorAction Stop
$rule | Get-NetFirewallAddressFilter | Select-Object LocalAddress, RemoteAddress
