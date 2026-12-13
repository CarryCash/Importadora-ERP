@echo off
rem Actualiza el ERP desde GitHub (hace antes una copia de seguridad).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\actualizar-erp.ps1"
