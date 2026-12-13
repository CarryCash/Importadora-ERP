@echo off
rem Instalador del ERP: genera las claves, levanta Docker y abre el ERP.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\instalar-erp.ps1"
