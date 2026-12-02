@echo off
setlocal
cd /d "%~dp0"
rem YuntechTTY launcher: start.bat [--dev | --rebuild]
rem Keep this file ASCII-only: cmd.exe misparses UTF-8 batch files.
rem User-facing messages (in Chinese) are printed by scripts\start.mjs.
where node >nul 2>nul
if errorlevel 1 (
  echo [YuntechTTY] Node.js not found. Please install Node.js 22 LTS: https://nodejs.org/
  start "" https://nodejs.org/
  pause
  exit /b 1
)
node "%~dp0scripts\start.mjs" %*
if errorlevel 1 (
  echo.
  echo [YuntechTTY] Failed to start. See the messages above.
  pause
  exit /b 1
)
endlocal
