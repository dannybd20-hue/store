@echo off
cd /d "%~dp0"
chcp 65001 >nul
where node >nul 2>nul || (echo Node.js is not installed. Download it from https://nodejs.org & pause & exit /b 1)
if not exist config.json (echo Missing config.json - see the "My agent" tab on the site. & pause & exit /b 1)
if not exist node_modules (echo Installing, this takes a minute... & call npm install --no-fund --no-audit)
node index.js
pause
