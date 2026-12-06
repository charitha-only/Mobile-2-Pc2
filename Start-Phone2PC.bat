@echo off
cd /d "%~dp0pc-app"
if not exist "dist\index.html" call npm run build
if not exist "dist-electron\main.js" call npm run build
node scripts/launch-electron.cjs
if errorlevel 1 pause
