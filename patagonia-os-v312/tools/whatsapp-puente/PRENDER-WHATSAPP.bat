@echo off
title WhatsApp - Patagonia OS (no cerrar)
cd /d "%~dp0"
if not exist node_modules call npm install --no-audit --no-fund
:loop
call npm start
echo Se cerro el puente. Vuelve a arrancar en 5 segundos...
timeout /t 5 >nul
goto loop
