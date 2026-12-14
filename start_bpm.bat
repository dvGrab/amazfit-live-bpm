@echo off
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo ERROR: Node.js is not installed. Please download it from https://nodejs.org
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo Installing dependencies...
  call npm install --omit=dev
)
start "" http://localhost:8765
node index.js %*
pause
