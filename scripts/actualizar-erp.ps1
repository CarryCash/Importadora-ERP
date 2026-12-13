# Actualiza el ERP a la ultima version de GitHub y lo reinicia. Los datos no se tocan.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
Write-Host '==> Haciendo una copia de seguridad antes de actualizar' -ForegroundColor Cyan
docker compose exec -T -w /app/backend backend node scripts/backup-now.js antes-de-actualizar
if ($LASTEXITCODE -ne 0) { Write-Host 'No se pudo hacer la copia (sigue la actualizacion).' -ForegroundColor Yellow }
Write-Host '==> Descargando la ultima version' -ForegroundColor Cyan
git pull --ff-only
if ($LASTEXITCODE -ne 0) { Write-Host 'No se pudo descargar la actualizacion.' -ForegroundColor Red; Read-Host 'Enter para cerrar'; exit 1 }
Write-Host '==> Reconstruyendo e iniciando' -ForegroundColor Cyan
docker compose up -d --build
Write-Host 'Listo. El ERP aplica solo los cambios de la base al iniciar.' -ForegroundColor Green
Read-Host 'Pulsa Enter para cerrar'
