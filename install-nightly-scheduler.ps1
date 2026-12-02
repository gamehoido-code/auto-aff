param (
    [string]$RunTime = "23:00",
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$ProjectRoot = (Get-Location).Path
$TaskName = "AffiliateFlow_Nightly_Optimize_And_Guard"
$RunnerScriptPath = Join-Path $ProjectRoot "scripts\run_nightly_tasks.ps1"
$LogsDir = Join-Path $ProjectRoot "logs"

if ($Uninstall) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
        Write-Host "✅ Đã gỡ bỏ tác vụ '$TaskName' khỏi Windows Task Scheduler." -ForegroundColor Green
    }
    exit 0
}

if (-not (Test-Path (Join-Path $ProjectRoot "package.json"))) {
    Write-Error "❌ Không tìm thấy package.json tại '$ProjectRoot'."
    exit 1
}

New-Item -ItemType Directory -Force -Path (Join-Path $ProjectRoot "scripts") | Out-Null
New-Item -ItemType Directory -Force -Path $LogsDir | Out-Null

$RunnerContent = @"
`$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
`$ProjectDir = "$ProjectRoot"
Set-Location -Path `$ProjectDir
`$DateStamp = Get-Date -Format "yyyy-MM-dd"
`$LogFile = Join-Path `$ProjectDir "logs\nightly_`$DateStamp.log"

& npm.cmd run optimize 2>&1 | Tee-Object -FilePath `$LogFile -Append
Start-Sleep -Seconds 5
& npm.cmd run guard:stock 2>&1 | Tee-Object -FilePath `$LogFile -Append
"@

Set-Content -Path $RunnerScriptPath -Value $RunnerContent -Encoding UTF8

$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Normal -File `"$RunnerScriptPath`"" -WorkingDirectory $ProjectRoot
$Trigger = New-ScheduledTaskTrigger -Daily -At $RunTime
$CurrentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$Principal = New-ScheduledTaskPrincipal -UserId $CurrentUser -LogonType Interactive -RunLevel Highest
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -WakeToRun -ExecutionTimeLimit (New-TimeSpan -Hours 2) -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null
Write-Host "✅ ĐÃ ĐĂNG KÝ THÀNH CÔNG WINDOWS TASK SCHEDULER ($TaskName lúc $RunTime)!" -ForegroundColor Green
