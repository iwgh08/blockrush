@echo off
cd /d "%~dp0"
if not exist node_modules (
  call npm.cmd install
)
node server.js
pause
