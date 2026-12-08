@echo off
setlocal enabledelayedexpansion
chcp 65001 >nul
cd /d "%~dp0"

echo.
echo  ========================================
echo   Liora Desktop Voice Shell
echo  ========================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Please install Node.js LTS from https://nodejs.org/
  pause
  exit /b 1
)

for /f "tokens=*" %%v in ('node -v') do set NODE_VER=%%v
echo [OK] Node %NODE_VER%

if not exist ".env" (
  if exist ".env.example" (
    copy /Y ".env.example" ".env" >nul
    echo [OK] Created .env from .env.example (you can also enter API keys directly in the Settings drawer).
  )
)

if not exist "node_modules" (
  echo [1/2] Installing dependencies ^(first run^)...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

if not exist "packages\server\dist\index.js" (
  set NEED_BUILD=1
)
if not exist "packages\web\dist\index.html" (
  set NEED_BUILD=1
)

if defined NEED_BUILD (
  echo [2/2] Building workspaces...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] Build failed.
    pause
    exit /b 1
  )
)

echo [OK] Launching Liora standalone desktop app...
call npm run desktop
if errorlevel 1 (
  echo [ERROR] Liora exited with an error.
  pause
  exit /b 1
)
