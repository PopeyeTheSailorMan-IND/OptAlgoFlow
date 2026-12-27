@echo off
setlocal enabledelayedexpansion
title OptAlgoFlow - Daily Folder Cleanup
color 0b
cls

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"

echo ======================================================================
echo           OptAlgoFlow - Daily Cleanup (Google Drive Friendly)
echo ======================================================================
echo.
echo   Folder: %ROOT%
echo.

:: Measure BEFORE stats
for /f "tokens=1,2 delims=|" %%a in ('powershell -NoProfile -ExecutionPolicy Bypass -Command "$files = Get-ChildItem -LiteralPath '%ROOT%' -Recurse -File -Force -ErrorAction SilentlyContinue; $sum = ($files | Measure-Object -Property Length -Sum).Sum; $mb = [math]::Round(($sum / 1MB), 2); Write-Output ($mb.ToString() + '|' + $files.Count)"') do (
    set "BEFORE_MB=%%a"
    set "BEFORE_CNT=%%b"
)
echo   Current size : %BEFORE_MB% MB  (%BEFORE_CNT% files)
echo.

:: ----------------------------------------------------------------------
:: STEP 1: Check for hidden running OptAlgoFlow backend
:: ----------------------------------------------------------------------
set "BACKEND_RUNNING=0"
set "BACKEND_PIDS="
for /f "delims=" %%p in ('powershell -NoProfile -ExecutionPolicy Bypass -Command "$procs = Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*uvicorn*main:app*' }; if ($procs) { ($procs | Select-Object -ExpandProperty ProcessId) -join ',' }"') do (
    set "BACKEND_PIDS=%%p"
)

if defined BACKEND_PIDS (
    set "BACKEND_RUNNING=1"
    color 0e
    echo   [WARNING] Hidden OptAlgoFlow backend is STILL running ^(PID: %BACKEND_PIDS%^).
    echo             Closing the browser does not stop the background engine.
    echo.
    set /p "STOP_BE=  Stop backend now? (Only if you are NOT trading) [Y/N]: "
    set "STOP_BE=!STOP_BE: =!"
    if /i "!STOP_BE!"=="Y" (
        powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='python.exe'\" -ErrorAction SilentlyContinue | Where-Object { $_.CommandLine -like '*uvicorn*main:app*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
        timeout /t 1 /nobreak >nul
        set "BACKEND_RUNNING=0"
        echo   [OK] Backend stopped.
    ) else (
        echo   [SKIP] Backend left running. Locked logs and mtm_history.tmp will be skipped.
    )
    echo.
    color 0b
)

:: ----------------------------------------------------------------------
:: STEP 2: 2-Option Cleanup Menu
:: ----------------------------------------------------------------------
echo   Choose cleanup mode:
echo.
echo     [1] Safe Clean
echo         Removes: *.log, mtm_history*.tmp, __pycache__, feed_diagnostics.jsonl,
echo                  frontend\node_modules, empty temp_chrome
echo         Keeps  : All mtm_history_*.json archive files
echo.
echo     [2] Safe Clean + Trim Old MTM Archives ^(Keep Last 2 Session Files^)
echo         Same as [1], plus deletes older mtm_history_*.json files
echo         ^(always keeps today's mtm_history.json + 2 latest session archives^)
echo.
echo     [0] Cancel
echo.
set /p "CHOICE=  Enter choice [1/2/0]: "
set "CHOICE=%CHOICE: =%"

if "%CHOICE%"=="0" (
    echo.
    echo   Cancelled. Nothing was deleted.
    timeout /t 2 >nul
    exit /b 0
)
if not "%CHOICE%"=="1" if not "%CHOICE%"=="2" (
    echo.
    echo   [ERROR] Invalid choice. Nothing was deleted.
    pause
    exit /b 1
)

echo.
echo ======================================================================
echo   Cleaning...
echo ======================================================================

:: Run cleanup via PowerShell for safe, accurate handling
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$root = '%ROOT%';" ^
  "$mode = '%CHOICE%';" ^
  "$beRunning = ('%BACKEND_RUNNING%' -eq '1');" ^
  "$deletedCount = 0;" ^
  "function Safe-Remove([string]$path, [string]$label) {" ^
  "  if (Test-Path -LiteralPath $path) {" ^
  "    try {" ^
  "      Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction Stop;" ^
  "      Write-Host ('  [DELETED] ' + $label);" ^
  "      $script:deletedCount++" ^
  "    } catch {" ^
  "      Write-Host ('  [LOCKED]  ' + $label + ' (in use, skipped)')" ^
  "    }" ^
  "  }" ^
  "}" ^
  "$nm = Join-Path $root 'frontend\node_modules';" ^
  "Safe-Remove $nm 'frontend\node_modules';" ^
  "$rootLogs = Get-ChildItem -LiteralPath $root -File -Filter '*.log' -Force -ErrorAction SilentlyContinue;" ^
  "foreach ($f in $rootLogs) { Safe-Remove $f.FullName $f.Name };" ^
  "$beLogs = Get-ChildItem -LiteralPath (Join-Path $root 'backend') -File -Filter '*.log' -Force -ErrorAction SilentlyContinue;" ^
  "foreach ($f in $beLogs) { Safe-Remove $f.FullName ('backend\' + $f.Name) };" ^
  "$pycs = Get-ChildItem -LiteralPath $root -Directory -Recurse -Filter '__pycache__' -Force -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notlike '*\.git\*' };" ^
  "foreach ($d in $pycs) { Safe-Remove $d.FullName ($d.FullName.Substring($root.Length).TrimStart('\')) };" ^
  "$dataDir = Join-Path $root 'backend\data';" ^
  "if (Test-Path -LiteralPath $dataDir) {" ^
  "  $conflictTmps = Get-ChildItem -LiteralPath $dataDir -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^mtm_history \(\d+\)\.tmp$' };" ^
  "  foreach ($f in $conflictTmps) { Safe-Remove $f.FullName ('backend\data\' + $f.Name) };" ^
  "  $activeTmp = Join-Path $dataDir 'mtm_history.tmp';" ^
  "  if (Test-Path -LiteralPath $activeTmp) {" ^
  "    if ($beRunning) {" ^
  "      Write-Host '  [SKIPPED] backend\data\mtm_history.tmp (backend is still running)'" ^
  "    } else {" ^
  "      Safe-Remove $activeTmp 'backend\data\mtm_history.tmp'" ^
  "    }" ^
  "  };" ^
  "  $diag = Join-Path $dataDir 'feed_diagnostics.jsonl';" ^
  "  if (Test-Path -LiteralPath $diag) {" ^
  "    if ($beRunning) {" ^
  "      Write-Host '  [SKIPPED] backend\data\feed_diagnostics.jsonl (backend is still running)'" ^
  "    } else {" ^
  "      Safe-Remove $diag 'backend\data\feed_diagnostics.jsonl'" ^
  "    }" ^
  "  };" ^
  "  if ($mode -eq '2') {" ^
  "    $archives = Get-ChildItem -LiteralPath $dataDir -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^mtm_history_\d{4}-\d{2}-\d{2}\.json$' } | Sort-Object Name -Descending;" ^
  "    if ($archives.Count -gt 2) {" ^
  "      $keep = ($archives | Select-Object -First 2 | Select-Object -ExpandProperty Name) -join ', ';" ^
  "      $toRemove = $archives | Select-Object -Skip 2;" ^
  "      foreach ($f in $toRemove) { Safe-Remove $f.FullName ('backend\data\' + $f.Name) };" ^
  "      Write-Host ('  [KEPT]    Last 2 MTM session archives: ' + $keep)" ^
  "    } else {" ^
  "      Write-Host ('  [OK]      Only ' + $archives.Count + ' MTM archive file(s) present - nothing older to remove.')" ^
  "    }" ^
  "  }" ^
  "};" ^
  "$tc = Join-Path $root 'temp_chrome';" ^
  "if ((Test-Path -LiteralPath $tc) -and ((Get-ChildItem -LiteralPath $tc -Force -ErrorAction SilentlyContinue).Count -eq 0)) {" ^
  "  Safe-Remove $tc 'temp_chrome (empty)'" ^
  "};" ^
  "if ($script:deletedCount -eq 0) { Write-Host '  [OK] Folder is already clean!' }"

:: Measure AFTER stats
for /f "tokens=1,2 delims=|" %%a in ('powershell -NoProfile -ExecutionPolicy Bypass -Command "$files = Get-ChildItem -LiteralPath '%ROOT%' -Recurse -File -Force -ErrorAction SilentlyContinue; $sum = ($files | Measure-Object -Property Length -Sum).Sum; $mb = [math]::Round(($sum / 1MB), 2); Write-Output ($mb.ToString() + '|' + $files.Count)"') do (
    set "AFTER_MB=%%a"
    set "AFTER_CNT=%%b"
)

echo.
echo ======================================================================
color 0a
echo   CLEANUP COMPLETE!
echo.
echo   Before : %BEFORE_MB% MB  (%BEFORE_CNT% files)
echo   After  : %AFTER_MB% MB  (%AFTER_CNT% files)
echo.
echo   Kept safe: .git, frontend\src, frontend\dist, backend\*.py,
echo              .env, .fyers_token.json, mtm_history.json (today),
echo              instrument_master.json, trade logs, calendars ^& state JSONs
echo ======================================================================
echo.
pause
exit /b 0
