@echo off
setlocal
cd /d "%~dp0"
set "OPTALGO_BAT_PATH=%~f0"
set "OPTALGO_DRY_RUN=%~1"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = $env:OPTALGO_BAT_PATH; $lines = Get-Content -LiteralPath $p -Encoding UTF8; $idx = [Array]::IndexOf($lines, '#__PS_START__'); if ($idx -lt 0) { Write-Error 'Missing PowerShell marker'; exit 1 }; $code = ($lines[($idx+1)..($lines.Length-1)] -join [Environment]::NewLine); & ([ScriptBlock]::Create($code))"
set "EXIT_CODE=%ERRORLEVEL%"
echo.
if /I not "%~1"=="--no-pause" if /I not "%~2"=="--no-pause" pause
exit /b %EXIT_CODE%

#__PS_START__
$ErrorActionPreference = 'Stop'

function Write-Section([string]$Title) {
    Write-Host ""
    Write-Host "------------------------------------------------------------" -ForegroundColor DarkGray
    Write-Host " $Title" -ForegroundColor Cyan
    Write-Host "------------------------------------------------------------" -ForegroundColor DarkGray
}

function Run-Git([string[]]$GitArgs, [switch]$AllowFailure) {
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        $raw = & git @GitArgs 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $prevPref
    }
    $stdout = New-Object System.Collections.Generic.List[string]
    $stderr = New-Object System.Collections.Generic.List[string]
    foreach ($item in $raw) {
        if ($item -is [System.Management.Automation.ErrorRecord]) {
            $stderr.Add($item.ToString())
        } else {
            $stdout.Add("$item")
        }
    }
    if (-not $AllowFailure -and $code -ne 0) {
        $errText = (($stderr + $stdout) -join "`n").Trim()
        throw "git $($GitArgs -join ' ') failed (exit $code): $errText"
    }
    return @{
        Code   = $code
        Output = @($stdout)
        Stderr = @($stderr)
    }
}

try {
    $isDryRun = ($env:OPTALGO_DRY_RUN -eq '--dry-run')

    Write-Host ""
    Write-Host "============================================================" -ForegroundColor Cyan
    Write-Host "  OptAlgoFlow :: One-Click Dashboard Update to GitHub" -ForegroundColor White
    if ($isDryRun) {
        Write-Host "  [DRY-RUN MODE: Preview only, no commit/push]" -ForegroundColor Yellow
    }
    Write-Host "============================================================" -ForegroundColor Cyan

    # 1. Verify git & repository
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        throw "Git is not installed or not available in PATH."
    }

    $inside = (Run-Git @('rev-parse', '--is-inside-work-tree')).Output -join ''
    if ($inside.Trim() -ne 'true') {
        throw "Current folder is not a Git repository."
    }

    $branch = ((Run-Git @('branch', '--show-current')).Output -join '').Trim()
    if ([string]::IsNullOrWhiteSpace($branch)) {
        $branch = 'main'
    }

    $remoteUrl = ((Run-Git @('remote', 'get-url', 'origin') -AllowFailure).Output -join '').Trim()

    # IST timestamp
    $istTz = [System.TimeZoneInfo]::FindSystemTimeZoneById('India Standard Time')
    $istNow = [System.TimeZoneInfo]::ConvertTimeFromUtc([DateTime]::UtcNow, $istTz)
    $timeDisplay = $istNow.ToString('dd-MMM-yyyy hh:mm:ss tt') + ' IST'
    $timeShort = $istNow.ToString('dd-MMM-yyyy hh:mm tt') + ' IST'

    # 2. Fetch latest remote state to compare from LAST GIT PUSH
    Write-Host "Checking last push on origin/$branch..." -ForegroundColor Gray
    $fetchRes = Run-Git @('fetch', 'origin', $branch, '--quiet') -AllowFailure
    if ($fetchRes.Code -ne 0) {
        Write-Host "Warning: Could not reach origin/$branch right now. Continuing with local remote-tracking ref..." -ForegroundColor Yellow
    }

    $prevRemoteRef = "origin/$branch"
    $prevRemoteRes = Run-Git @('rev-parse', $prevRemoteRef) -AllowFailure
    $prevRemoteHead = if ($prevRemoteRes.Code -eq 0) { ($prevRemoteRes.Output -join '').Trim() } else { '' }
    $prevRemoteShort = if ($prevRemoteHead) { ((Run-Git @('rev-parse', '--short', $prevRemoteHead)).Output -join '').Trim() } else { 'none' }

    # 3. Check pending working-tree changes & unpushed local commits
    $statusLines = @((Run-Git @('status', '--porcelain')).Output | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    $unpushedCount = 0
    if ($prevRemoteHead) {
        $cntText = ((Run-Git @('rev-list', "$prevRemoteRef..HEAD", '--count')).Output -join '').Trim()
        [int]::TryParse($cntText, [ref]$unpushedCount) | Out-Null
    }

    if ($statusLines.Count -eq 0 -and $unpushedCount -eq 0) {
        Write-Section "Status"
        Write-Host "Already up to date with origin/$branch ($prevRemoteShort)." -ForegroundColor Green
        Write-Host "No new changes found since last Git push." -ForegroundColor Gray
        exit 0
    }

    # 4. Auto-rebuild frontend/dist if frontend source changed
    $changedPathsRaw = New-Object System.Collections.Generic.List[string]
    foreach ($line in $statusLines) {
        if ($line.Length -ge 4) {
            $p = $line.Substring(3).Trim()
            if ($p -match ' -> (.+)$') { $p = $Matches[1].Trim() }
            $p = $p.Trim('"')
            $changedPathsRaw.Add($p)
        }
    }
    if ($unpushedCount -gt 0 -and $prevRemoteHead) {
        $unpushedFiles = (Run-Git @('diff', '--name-only', "$prevRemoteRef..HEAD")).Output
        foreach ($uf in $unpushedFiles) {
            if (-not [string]::IsNullOrWhiteSpace($uf)) { $changedPathsRaw.Add($uf.Trim()) }
        }
    }

    $needsFrontendBuild = $false
    $distIndex = Join-Path (Get-Location) 'frontend\dist\index.html'
    $distMtime = if (Test-Path -LiteralPath $distIndex) { (Get-Item -LiteralPath $distIndex).LastWriteTimeUtc } else { [DateTime]::MinValue }
    foreach ($cp in $changedPathsRaw) {
        if ($cp -match '^frontend/(src/|index\.html$|package\.json$|tailwind\.config|postcss\.config|vite\.config)') {
            $fullCp = Join-Path (Get-Location) ($cp -replace '/', '\')
            if (-not (Test-Path -LiteralPath $fullCp) -or (Get-Item -LiteralPath $fullCp).LastWriteTimeUtc -gt $distMtime) {
                $needsFrontendBuild = $true
                break
            }
        }
    }

    if ($needsFrontendBuild) {
        if (Get-Command npm -ErrorAction SilentlyContinue) {
            Write-Section "Building Frontend Bundle (frontend/dist)"
            if ($isDryRun) {
                Write-Host "[Dry-Run] Would run 'npm run build' inside frontend\" -ForegroundColor Yellow
            } else {
                Push-Location (Join-Path (Get-Location) 'frontend')
                try {
                    & npm run build
                    if ($LASTEXITCODE -ne 0) {
                        throw "Frontend build failed (exit $LASTEXITCODE). Aborting Git push so broken UI is not pushed."
                    }
                } finally {
                    Pop-Location
                }
                Write-Host "Frontend bundle rebuilt successfully." -ForegroundColor Green
            }
        } else {
            Write-Host "Note: npm not found in PATH; skipping frontend rebuild." -ForegroundColor Yellow
        }
    }

    # 5. Stage all changes (if working tree has modifications)
    $commitCreated = $false
    $commitMessage = ''

    $postBuildStatus = @((Run-Git @('status', '--porcelain')).Output | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })

    if ($postBuildStatus.Count -gt 0) {
        if (-not $isDryRun) {
            Run-Git @('add', '-A') | Out-Null
            $stagedStatusLines = @((Run-Git @('diff', '--cached', '--name-status')).Output | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
            $numstatLines = @((Run-Git @('diff', '--cached', '--numstat')).Output | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        } else {
            # In dry-run, inspect current working tree + staged diff without modifying index
            $stagedStatusLines = New-Object System.Collections.Generic.List[string]
            foreach ($line in $postBuildStatus) {
                if ($line.Length -ge 4) {
                    $code = $line.Substring(0, 2).Trim()
                    $path = $line.Substring(3).Trim().Trim('"')
                    $tag = if ($code -match 'D') { 'D' } elseif ($code -match 'A|\?') { 'A' } else { 'M' }
                    $stagedStatusLines.Add("$tag`t$path")
                }
            }
            $numstatLines = @((Run-Git @('diff', '--numstat')).Output | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
        }

        # Safety check: verify no secrets/runtime files are staged
        foreach ($sl in $stagedStatusLines) {
            $parts = $sl -split "`t"
            $fp = if ($parts.Length -ge 2) { $parts[$parts.Length - 1] } else { '' }
            if ($fp -match '(^|/)\.env($|\.(?!example$))|\.fyers_token\.json$|\.key$|\.pem$|^backend/data/') {
                if (-not $isDryRun) { Run-Git @('reset', 'HEAD', '--', $fp) -AllowFailure | Out-Null }
                throw "Safety block: Sensitive or runtime file '$fp' was detected. Push aborted."
            }
        }

        # Parse numstat map: path -> "+ins/-del"
        $statMap = @{}
        foreach ($nl in $numstatLines) {
            $np = $nl -split "`t"
            if ($np.Length -ge 3) {
                $ins = $np[0]
                $del = $np[1]
                $fpath = $np[2]
                if ($ins -eq '-' -or $del -eq '-') {
                    $statMap[$fpath] = 'binary'
                } else {
                    $statMap[$fpath] = "+$ins/-$del"
                }
            }
        }

        # Build human-readable summary of WHAT changed
        $highlights = New-Object System.Collections.Generic.List[string]
        $detailLines = New-Object System.Collections.Generic.List[string]
        $distChangedCount = 0
        $nonDistCount = 0

        foreach ($sl in $stagedStatusLines) {
            $parts = $sl -split "`t"
            $chgCode = $parts[0].Trim()
            $fpath = $parts[$parts.Length - 1].Trim()

            if ($fpath -like 'frontend/dist/*') {
                $distChangedCount += 1
                continue
            }

            $nonDistCount += 1
            $baseName = [System.IO.Path]::GetFileNameWithoutExtension($fpath)
            if ([string]::IsNullOrWhiteSpace($baseName)) {
                $baseName = [System.IO.Path]::GetFileName($fpath.TrimEnd('/'))
            }
            if (-not [string]::IsNullOrWhiteSpace($baseName) -and -not $highlights.Contains($baseName)) {
                $highlights.Add($baseName)
            }

            $deltaText = if ($statMap.ContainsKey($fpath)) { " ($($statMap[$fpath]))" } else { '' }
            $detailLines.Add("- [$chgCode] $fpath$deltaText")
        }

        if ($distChangedCount -gt 0) {
            $detailLines.Add("- [BUILD] frontend/dist/* ($distChangedCount asset file(s) synced)")
        }

        if ($highlights.Count -gt 0) {
            $shown = @($highlights | Select-Object -First 4)
            $extra = $highlights.Count - $shown.Count
            $topicText = $shown -join ', '
            if ($extra -gt 0) {
                $topicText += " +$extra more"
            }
        } elseif ($distChangedCount -gt 0) {
            $topicText = 'frontend/dist bundle'
        } else {
            $topicText = 'workspace files'
        }

        $totalFilesCount = $nonDistCount + $(if ($distChangedCount -gt 0) { 1 } else { 0 })
        $subject = "Dashboard Update [$timeShort]: $topicText ($totalFilesCount item(s))"

        $bodyLines = New-Object System.Collections.Generic.List[string]
        $bodyLines.Add($subject)
        $bodyLines.Add('')
        $bodyLines.Add("Updated at : $timeDisplay")
        $bodyLines.Add("Base Push  : origin/$branch ($prevRemoteShort)")
        $bodyLines.Add('Changes:')
        foreach ($dl in $detailLines) {
            $bodyLines.Add($dl)
        }
        $commitMessage = ($bodyLines -join "`n")

        Write-Section "Auto-Generated Commit Message"
        Write-Host $commitMessage -ForegroundColor White

        if (-not $isDryRun) {
            $tmpMsgFile = [System.IO.Path]::GetTempFileName()
            try {
                [System.IO.File]::WriteAllText($tmpMsgFile, $commitMessage, (New-Object System.Text.UTF8Encoding($false)))
                Run-Git @('commit', '-F', $tmpMsgFile) | Out-Null
                $commitCreated = $true
            } finally {
                if (Test-Path -LiteralPath $tmpMsgFile) {
                    Remove-Item -LiteralPath $tmpMsgFile -Force -ErrorAction SilentlyContinue
                }
            }
        }
    }

    if ($isDryRun) {
        Write-Section "Dry-Run Summary"
        Write-Host "No commit or push executed (--dry-run)." -ForegroundColor Yellow
        exit 0
    }

    # 6. Rebase if remote moved ahead, then push to GitHub
    if ($prevRemoteHead) {
        $behindCntText = ((Run-Git @('rev-list', "HEAD..$prevRemoteRef", '--count')).Output -join '').Trim()
        $behindCnt = 0
        [int]::TryParse($behindCntText, [ref]$behindCnt) | Out-Null
        if ($behindCnt -gt 0) {
            Write-Section "Syncing Remote Updates ($behindCnt commit(s) ahead on origin/$branch)"
            $rebaseRes = Run-Git @('pull', '--rebase', 'origin', $branch) -AllowFailure
            if ($rebaseRes.Code -ne 0) {
                Run-Git @('rebase', '--abort') -AllowFailure | Out-Null
                throw "Rebase conflict while pulling origin/$branch. Rebase aborted safely; please resolve manually."
            }
        }
    }

    Write-Section "Pushing to GitHub (origin/$branch)"
    $pushRes = Run-Git @('push', 'origin', $branch)
    foreach ($pl in ($pushRes.Output + $pushRes.Stderr)) {
        if (-not [string]::IsNullOrWhiteSpace($pl)) {
            Write-Host $pl -ForegroundColor Gray
        }
    }

    $newHead = ((Run-Git @('rev-parse', 'HEAD')).Output -join '').Trim()
    $newHeadShort = ((Run-Git @('rev-parse', '--short', 'HEAD')).Output -join '').Trim()

    # 7. Final report showing everything updated since last push
    Write-Section "Update Complete - Summary of Pushed Changes"
    Write-Host "When        : $timeDisplay" -ForegroundColor Green
    Write-Host "Branch      : $branch -> $remoteUrl" -ForegroundColor Green
    Write-Host "Range       : $prevRemoteShort .. $newHeadShort" -ForegroundColor Green
    Write-Host ""

    if ($prevRemoteHead) {
        $commitsLog = (Run-Git @('log', '--oneline', "$prevRemoteHead..$newHead")).Output
        if ($commitsLog.Count -gt 0) {
            Write-Host "Commits Pushed:" -ForegroundColor Yellow
            foreach ($cl in $commitsLog) {
                Write-Host "  $cl" -ForegroundColor White
            }
            Write-Host ""
        }
        Write-Host "Files Updated Since Last Push ($prevRemoteShort):" -ForegroundColor Yellow
        $diffStat = (Run-Git @('diff', '--stat', "$prevRemoteHead..$newHead")).Output
        foreach ($ds in $diffStat) {
            Write-Host "  $ds" -ForegroundColor White
        }
    } else {
        $showStat = (Run-Git @('show', '--stat', '--oneline', $newHead)).Output
        foreach ($ss in $showStat) {
            Write-Host "  $ss" -ForegroundColor White
        }
    }

    Write-Host ""
    Write-Host "SUCCESS: All Dashboard changes are now live on GitHub!" -ForegroundColor Green
    exit 0
}
catch {
    Write-Host ""
    Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
