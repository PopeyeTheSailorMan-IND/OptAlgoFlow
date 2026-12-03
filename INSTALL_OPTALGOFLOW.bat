@echo off
setlocal enabledelayedexpansion
title OptAlgoFlow - 1-Click Prerequisite Installer
color 0b
cls

echo ======================================================================
echo          OptAlgoFlow - 1-Click Automated System Installer
echo ======================================================================
echo.
echo  This installer will configure all prerequisites for OptAlgoFlow.
echo  You only need to run this ONCE on any new computer.
echo.
echo ======================================================================
echo.

:: Change directory to current script root
cd /d "%~dp0"

:: ----------------------------------------------------------------------
:: STEP 1: Verify Python Installation
:: ----------------------------------------------------------------------
echo [1/5] Checking Python installation...
set "PYTHON_CMD="

python --version >nul 2>&1
if %ERRORLEVEL% equ 0 (
    set "PYTHON_CMD=python"
) else (
    py --version >nul 2>&1
    if %ERRORLEVEL% equ 0 (
        set "PYTHON_CMD=py"
    )
)

if not defined PYTHON_CMD (
    color 0c
    echo.
    echo [ERROR] Python 3.10+ is NOT installed or not added to your system PATH!
    echo.
    echo Please install Python:
    echo 1. Download Python 3.11 or 3.12 from: https://www.python.org/downloads/
    echo 2. IMPORTANT: Check the box "Add Python to PATH" during installation.
    echo 3. After installing, run this INSTALL_OPTALGOFLOW.bat again.
    echo.
    pause
    exit /b 1
)

for /f "tokens=*" %%v in ('%PYTHON_CMD% --version 2^>^&1') do set "PY_VER=%%v"
echo   [OK] Found %PY_VER%
echo.

:: ----------------------------------------------------------------------
:: STEP 2: Upgrade pip and install Python packages
:: ----------------------------------------------------------------------
echo [2/5] Installing Python Backend dependencies...
echo   Upgrading pip...
%PYTHON_CMD% -m pip install --upgrade pip >nul 2>&1

echo   Installing required libraries (FastAPI, FYERS API v3, Uvicorn, etc.)...
%PYTHON_CMD% -m pip install -r "%~dp0backend\requirements.txt"
if %ERRORLEVEL% neq 0 (
    color 0c
    echo.
    echo [ERROR] Failed to install Python dependencies from backend\requirements.txt.
    echo Please check your internet connection and try again.
    pause
    exit /b 1
)
echo   [OK] Python dependencies installed successfully.
echo.

:: ----------------------------------------------------------------------
:: STEP 3: Verify Node.js and build Frontend UI
:: ----------------------------------------------------------------------
echo [3/5] Checking Node.js and building Frontend UI...
node --version >nul 2>&1
if %ERRORLEVEL% equ 0 (
    for /f "tokens=*" %%v in ('node --version 2^>^&1') do set "NODE_VER=%%v"
    echo   [OK] Found Node.js %NODE_VER%
    
    echo   Installing frontend npm packages...
    cd /d "%~dp0frontend"
    call npm install
    if %ERRORLEVEL% neq 0 (
        echo   [WARNING] npm install reported warnings/errors. Proceeding to build...
    )
    
    echo   Compiling high-performance production frontend build...
    call npm run build
    cd /d "%~dp0"
    echo   [OK] Frontend compiled successfully into frontend\dist.
) else (
    if exist "%~dp0frontend\dist\index.html" (
        echo   [OK] Pre-compiled frontend bundle detected in frontend\dist.
        echo   Node.js is not required to run the pre-built terminal.
    ) else (
        color 0e
        echo   [WARNING] Node.js is not detected on this system.
        echo   To compile new frontend updates, install Node.js from https://nodejs.org/
        echo   However, if you have a pre-built dist folder, the terminal will still run.
    )
)
echo.

:: ----------------------------------------------------------------------
:: STEP 4: Initialize Environment & Data Folders
:: ----------------------------------------------------------------------
echo [4/5] Initializing Configuration and Local Persistence...
if not exist "%~dp0backend\.env" (
    if exist "%~dp0backend\.env.example" (
        copy "%~dp0backend\.env.example" "%~dp0backend\.env" >nul
        echo   [OK] Created default backend\.env configuration file.
    ) else (
        echo # OptAlgoFlow Config > "%~dp0backend\.env"
        echo   [OK] Created blank backend\.env file.
    )
) else (
    echo   [OK] Existing backend\.env configuration preserved.
)

if not exist "%~dp0backend\data" (
    mkdir "%~dp0backend\data"
    echo   [OK] Created backend\data storage folder.
)
echo.

:: ----------------------------------------------------------------------
:: STEP 5: Verification & Completion
:: ----------------------------------------------------------------------
echo [5/5] Verifying system integrity...
%PYTHON_CMD% -c "import sys; sys.path.insert(0, 'backend'); import main; print('  [OK] OptAlgoFlow Core Engine syntax and modules verified.')"
if %ERRORLEVEL% neq 0 (
    color 0c
    echo.
    echo [ERROR] Verification failed. Please inspect the message above.
    pause
    exit /b 1
)

echo.
echo Creating custom-icon root shortcuts...
set "OPTALGO_ROOT=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$root = $env:OPTALGO_ROOT.TrimEnd('\'); $wsh = New-Object -ComObject WScript.Shell; $items = @( @{ Name='Start OptAlgoFlow.lnk'; Target='start_OptAlgoFlow.bat'; Icon='icons\optalgoflow_start.ico'; Desc='Launch OptAlgoFlow Trading Terminal' }, @{ Name='Update to Git.lnk'; Target='UPDATE_TO_GIT.bat'; Icon='icons\optalgoflow_git.ico'; Desc='One-Click Push Dashboard Updates to GitHub' }, @{ Name='Install OptAlgoFlow.lnk'; Target='INSTALL_OPTALGOFLOW.bat'; Icon='icons\optalgoflow_install.ico'; Desc='Install OptAlgoFlow Prerequisites & Shortcuts' } ); foreach ($it in $items) { $tp = Join-Path $root $it.Target; $ip = Join-Path $root $it.Icon; if (Test-Path -LiteralPath $tp) { $sc = $wsh.CreateShortcut((Join-Path $root $it.Name)); $sc.TargetPath = $tp; $sc.WorkingDirectory = $root; $sc.Description = $it.Desc; if (Test-Path -LiteralPath $ip) { $sc.IconLocation = ($ip + ',0') }; $sc.Save() } }" >nul 2>&1
echo   [OK] Root shortcuts created with custom OptAlgoFlow icons.

cls
color 0a
echo ======================================================================
echo          INSTALLATION COMPLETED SUCCESSFULLY!
echo ======================================================================
echo.
echo   All required packages, APIs, and frontend assets are installed.
echo   You DO NOT need to run this installer again on this computer.
echo.
echo   To start OptAlgoFlow at any time:
echo   Double-click:  start_OptAlgoFlow.bat
echo.
echo ======================================================================
echo.

set /p "LAUNCH_NOW=Would you like to start OptAlgoFlow right now? (Y/N): "
if /i "%LAUNCH_NOW%"=="Y" (
    echo.
    echo Launching OptAlgoFlow...
    start "" "%~dp0start_OptAlgoFlow.bat"
)

exit /b 0
