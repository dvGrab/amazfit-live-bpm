@echo off
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel% neq 0 (
  echo FEHLER: Node.js ist nicht installiert. Bitte von https://nodejs.org herunterladen.
  pause
  exit /b 1
)
if not exist "node_modules" (
  echo Installiere Abhaengigkeiten...
  call npm install --omit=dev
)
start "" http://localhost:8765
node index.js %*
pause
