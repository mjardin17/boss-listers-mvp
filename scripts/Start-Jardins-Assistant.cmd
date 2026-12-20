@echo off
rem Double-click this file to start Boss Listers with the Jardins Assistant.
rem Windows only. Nothing is sent anywhere: this just starts the app on this computer.
setlocal
cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not on this computer. Install the LTS version from https://nodejs.org and try again.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo Installing the app's parts for the first time. This takes a few minutes...
  call npm ci
  if errorlevel 1 (
    echo.
    echo The install did not finish. Check your internet connection and run this file again.
    echo.
    pause
    exit /b 1
  )
)

if not exist ".env.local" (
  echo.
  echo There is no .env.local file yet. ASSISTANT_SETUP.md has the block to copy into it.
  echo.
  pause
)

echo.
echo Starting Boss Listers...
echo The Jardins Assistant is at http://localhost:3001/assistant
echo Close this window to stop it.
echo.
call npm run dev
endlocal
