@echo off
title OptAlgoFlow Terminal
cls

echo ======================================================================
echo          OptAlgoFlow - Institutional Option Selling Terminal
echo ======================================================================
echo.

:: 1. Clear any stale process on port 8000 and orphaned uvicorn workers
for /f "tokens=5" %%a in ('netstat -aon 2^>nul ^| findstr ":8000" ^| findstr "LISTENING"') do (
    taskkill /f /pid %%a >nul 2>&1
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" | Where-Object { $_.CommandLine -like '*uvicorn*main:app*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

:: 2. Launch FastAPI Engine in background with ZERO extra windows
echo Starting High-Speed Engine (Port 8000)...
cd /d "%~dp0backend"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process python -ArgumentList '-m uvicorn main:app --host 127.0.0.1 --port 8000' -WorkingDirectory '%~dp0backend' -WindowStyle Hidden"

:: 3. Active Health Check: Wait until engine is online
echo Waiting for engine to initialize...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ready = $false; for ($i=0; $i -lt 30; $i++) { try { $r = Invoke-WebRequest -Uri 'http://127.0.0.1:8000/api/status' -UseBasicParsing -TimeoutSec 1; if ($r.StatusCode -eq 200) { $ready = $true; break } } catch {}; Start-Sleep -Milliseconds 300 }; if (-not $ready) { exit 1 }"

if %ERRORLEVEL% neq 0 (
    echo [ERROR] Backend engine failed to start.
    pause
    exit /b 1
)

:: 4. Open the browser
echo Opening Terminal in your browser...
start http://127.0.0.1:8000

cls
echo ======================================================================
echo          OptAlgoFlow - Institutional Option Selling Terminal
echo ======================================================================
echo.
echo    STATUS: 100%% ONLINE AND LIVE
echo    URL:    http://127.0.0.1:8000
echo.
echo    - NIFTY Lot Size: 65  ^|  SENSEX Lot Size: 20
echo    - Auto-Slicing: NIFTY ^> 1625 Qty, SENSEX ^> 1000 Qty (single order up to limit)
echo    - Market Protection Order: +-15%% from LTP Active
echo    - Execution Broker: XTS Interactive API (PRO61 / SB01)
echo    - Market Data Feed: FYERS API v3
echo.
echo ======================================================================
echo.
echo Press Ctrl+C or close this window to stop the terminal server.
pause >nul
