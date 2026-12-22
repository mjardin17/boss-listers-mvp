@echo off
title BossListers - Vercel key mover
cd /d "%~dp0.."
echo BossListers key mover: sends your .env.local settings to Vercel.
echo No key is shown on screen.
echo.
node scripts\vercel-key-mover.js
echo.
pause
