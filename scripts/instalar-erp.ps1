# Instalador del ERP (D86). Se abre con Instalar-ERP.bat (doble clic).
# - Crea el archivo .env con claves al azar (solo la primera vez).
# - Elige la carpeta de copias (OneDrive o Google Drive la suben a la nube).
# - Abre el puerto de cajas (3002) en el firewall, solo para la red privada.
# - Levanta el ERP con Docker y lo abre en el navegador.
# Se puede volver a ejecutar sin perder nada: si .env ya existe, no lo toca.

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$Host.UI.RawUI.WindowTitle = 'Instalar el ERP'

function Write-Step($text) { Write-Host ''; Write-Host "==> $text" -ForegroundColor Cyan }
function Stop-WithError($text) {
  Write-Host ''
  Write-Host "ERROR: $text" -ForegroundColor Red
  Read-Host 'Pulsa Enter para cerrar'
  exit 1
}
function New-Secret([int]$length) {
  $chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'.ToCharArray()
  $bytes = New-Object byte[] ($length)
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  -join ($bytes | ForEach-Object { $chars[$_ % $chars.Length] })
}
function Write-Utf8NoBom($path, $text) {
  [System.IO.File]::WriteAllText($path, $text, (New-Object System.Text.UTF8Encoding($false)))
}

Write-Host '============================================' -ForegroundColor Green
Write-Host '   Instalacion del ERP en esta computadora' -ForegroundColor Green
Write-Host '============================================' -ForegroundColor Green

# 1. Docker
Write-Step 'Revisando Docker Desktop'
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  Stop-WithError 'Docker Desktop no esta instalado. Descargalo de https://www.docker.com/products/docker-desktop/ , instalalo, reinicia y vuelve a abrir este instalador.'
}
$dockerOk = $false
try { docker info *> $null; $dockerOk = ($LASTEXITCODE -eq 0) } catch { $dockerOk = $false }
if (-not $dockerOk) {
  $desktop = Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe'
  if (Test-Path $desktop) { Start-Process $desktop | Out-Null }
  Write-Host 'Esperando a que Docker Desktop termine de iniciar (puede tardar 1 o 2 minutos)...'
  for ($i = 0; $i -lt 60 -and -not $dockerOk; $i++) {
    Start-Sleep -Seconds 5
    try { docker info *> $null; $dockerOk = ($LASTEXITCODE -eq 0) } catch { $dockerOk = $false }
  }
  if (-not $dockerOk) { Stop-WithError 'Docker Desktop no respondio. Abrelo a mano, espera a que diga "Engine running" y vuelve a ejecutar el instalador.' }
}
Write-Host 'Docker esta listo.'

# 2. Carpeta de copias y archivo .env
$envFile = Join-Path $root '.env'
if (Test-Path $envFile) {
  Write-Step 'El archivo .env ya existe: se conservan tus claves'
} else {
  Write-Step 'Carpeta para las copias de seguridad'
  $suggested = if ($env:OneDrive) { Join-Path $env:OneDrive 'ERP-Copias' } else { 'C:\ERP-Copias' }
  Write-Host 'El ERP guardara ahi una copia diaria de toda la informacion.'
  Write-Host 'Si la carpeta esta dentro de OneDrive (o Google Drive la sincroniza), se sube sola a la nube.'
  $answer = Read-Host "Carpeta [Enter = $suggested]"
  $backupDir = if ([string]::IsNullOrWhiteSpace($answer)) { $suggested } else { $answer.Trim().Trim('"') }
  New-Item -ItemType Directory -Force -Path $backupDir | Out-Null

  $keysCopy = Join-Path $backupDir 'ERP-claves.env'
  $content = $null
  if (Test-Path $keysCopy) {
    $reuse = Read-Host 'En esa carpeta hay claves de una instalacion anterior (ERP-claves.env). Usarlas para poder restaurar esas copias? [S/n]'
    if ($reuse -notmatch '^[nN]') { $content = Get-Content $keysCopy -Raw }
  }
  if (-not $content) {
    Write-Step 'Creando las claves del sistema (.env)'
    $content = @"
# Claves del ERP generadas por el instalador el $(Get-Date -Format 'yyyy-MM-dd HH:mm').
# No las compartas. Sin este archivo no se pueden leer la firma del SRI ni los datos cifrados.
DATABASE_PASSWORD=$(New-Secret 32)
JWT_SECRET=$(New-Secret 64)
SRI_CERT_SECRET=$(New-Secret 64)
PGADMIN_EMAIL=admin@importadora.com
PGADMIN_PASSWORD=$(New-Secret 20)
"@
  }
  # La carpeta de copias de ESTA computadora (puede cambiar al restaurar en otra PC).
  $content = ($content -split "`r?`n" | Where-Object { $_ -notmatch '^BACKUP_DIR=' }) -join "`n"
  $content = $content.TrimEnd() + "`nBACKUP_DIR=$backupDir`n"
  Write-Utf8NoBom $envFile $content
  Write-Host "Claves guardadas en $envFile"

  $save = Read-Host 'Guardar tambien una copia de las claves en la carpeta de copias? Sirve para restaurar en otra PC si esta se dana. [S/n]'
  if ($save -notmatch '^[nN]') {
    Write-Utf8NoBom $keysCopy $content
    Write-Host "Copia de las claves: $keysCopy (no compartas esa carpeta con nadie)."
  }
}

# 3. Firewall para las cajas
Write-Step 'Permitiendo que las cajas de la red se conecten (puerto 3002)'
$rule = Get-NetFirewallRule -DisplayName 'ERP - cajas (3002)' -ErrorAction SilentlyContinue
if ($rule) {
  Write-Host 'La regla del firewall ya existe.'
} else {
  Write-Host 'Windows pedira permiso de administrador para crear la regla.'
  try {
    Start-Process powershell -Verb RunAs -Wait -ArgumentList '-NoProfile','-Command','New-NetFirewallRule -DisplayName ''ERP - cajas (3002)'' -Direction Inbound -Protocol TCP -LocalPort 3002 -Profile Private -Action Allow'
    Write-Host 'Regla creada.'
  } catch {
    Write-Host 'No se creo la regla (se cancelo el permiso). Las cajas no podran conectarse hasta crearla; puedes volver a ejecutar el instalador.' -ForegroundColor Yellow
  }
}

# 4. Levantar el ERP
Write-Step 'Construyendo e iniciando el ERP (la primera vez tarda varios minutos)'
docker compose up -d --build
if ($LASTEXITCODE -ne 0) { Stop-WithError 'Docker no pudo iniciar el ERP. Revisa el mensaje de arriba.' }

Write-Step 'Esperando a que el ERP responda'
$ready = $false
for ($i = 0; $i -lt 90 -and -not $ready; $i++) {
  try { $r = Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 http://localhost:3000/login; $ready = ($r.StatusCode -eq 200) } catch { Start-Sleep -Seconds 4 }
}
if (-not $ready) { Stop-WithError 'El ERP no respondio a tiempo. Revisa con: docker compose logs backend frontend' }

# 5. Acceso directo y resumen
$shortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'ERP.url'
Write-Utf8NoBom $shortcut "[InternetShortcut]`r`nURL=http://localhost:3000/`r`n"

$ip = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } | Select-Object -First 1).IPAddress

Write-Host ''
Write-Host '============================================' -ForegroundColor Green
Write-Host '   El ERP esta listo' -ForegroundColor Green
Write-Host '============================================' -ForegroundColor Green
Write-Host 'ERP (solo en esta PC):  http://localhost:3000   (acceso directo "ERP" en el escritorio)'
if ($ip) { Write-Host "Direccion para las cajas: $ip   (escribela en la app Caja)" }
Write-Host 'Para que el ERP arranque solo: en Docker Desktop > Settings > General, activa "Start Docker Desktop when you sign in".'
Write-Host ''
Start-Process 'http://localhost:3000/'
Read-Host 'Pulsa Enter para cerrar'
