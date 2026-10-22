@echo off
rem Double-click to start Perfect Suit on Windows. Close this window (or press Ctrl+C) to stop it.
setlocal
cd /d "%~dp0"
title Perfect Suit
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install the LTS version, 24 or newer, from https://nodejs.org
  echo then double-click this file again.
  pause
  exit /b 1
)
if exist node_modules (
  node scripts\install-check.mjs
  if errorlevel 1 (
    echo Reinstalling dependencies for this computer, about a minute...
    rmdir /s /q node_modules
  )
)
if not exist node_modules (
  echo First run: installing dependencies, one time, about a minute...
  call npm install --no-fund --no-audit
  if errorlevel 1 (
    echo The install failed. Check your internet connection and try again.
    pause
    exit /b 1
  )
)
call npm start
if errorlevel 1 pause
