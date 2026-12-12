@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0instalar-windows.ps1" %*
if errorlevel 1 (
  echo.
  echo No se pudo abrir el asistente grafico. Revisa que PowerShell este disponible en este equipo.
  pause
)
