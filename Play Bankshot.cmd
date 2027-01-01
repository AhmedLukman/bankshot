@echo off
setlocal
cd /d "%~dp0"
title Bankshot
node scripts\build-state.mjs --check
if errorlevel 1 (
  if errorlevel 2 (
    call npm.cmd ci --include=dev
    if errorlevel 1 goto problem
    node scripts\build-state.mjs --installed
    if errorlevel 1 goto problem
  )
  call npm.cmd run build
  if errorlevel 1 goto problem
)
node "%~dp0launch.mjs"
if errorlevel 1 goto problem
exit /b 0
:problem
echo Check the message above. Bankshot requires Node.js 24.
pause
exit /b 1
