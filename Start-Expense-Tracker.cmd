@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (
  echo Install Node.js 24 LTS from https://nodejs.org and open this file again.
  pause
  exit /b 1
)
if not exist "node_modules\.bin\vite.cmd" (
  call npm ci
  if errorlevel 1 goto failed
)
call npm run demo -- --open
if errorlevel 1 goto failed
exit /b 0
:failed
echo Startup failed. Read the message above.
pause
exit /b 1
