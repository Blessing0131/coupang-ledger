@echo off
setlocal
cd /d "%~dp0"
set "NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo Windows Node.js 24 or later is required.
  pause
  exit /b 1
)
if /i "%~1"=="--check" (
  "%NODE%" --no-warnings pc\check.mjs
  exit /b
)
if /i "%~1"=="--december-demo" (
  "%NODE%" --no-warnings pc\server.mjs --open --december-demo
) else if /i "%~1"=="--demo" (
  "%NODE%" --no-warnings pc\server.mjs --open --demo
) else (
  "%NODE%" --no-warnings pc\server.mjs --open --port=49273
)
if errorlevel 1 pause
