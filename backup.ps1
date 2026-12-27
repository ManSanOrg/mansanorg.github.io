# Copies a notes repository to a normal folder on this PC, with its full history. Windows runs it every day.
#   First time:  git clone -c core.autocrlf=false -c core.longpaths=true https://github.com/OWNER/REPOSITORY "FOLDER"
#   Every day:   $run = New-ScheduledTaskAction -Execute powershell.exe -Argument '-NoProfile -WindowStyle Hidden -File "PATH\backup.ps1" -Folder "FOLDER"'
#                $how = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
#                Register-ScheduledTask 'Learning notes backup' -Action $run -Settings $how -Trigger (New-ScheduledTaskTrigger -Daily -At 12:00)
param([Parameter(Mandatory)][string]$Folder, [int]$Tries = 3, [int]$WaitSeconds = 300)

$env:GIT_TERMINAL_PROMPT = '0'; $env:GCM_INTERACTIVE = 'never' # nobody is there to answer a sign-in window
$log = Join-Path $Folder '.git\backup.log'
$good = Join-Path $Folder '.git\last-good-backup'
$now = Get-Date

function Invoke-Copy {
  if (-not (Test-Path (Join-Path $Folder '.git'))) { return "The backup folder $Folder is missing." }
  $answer = git -C $Folder fetch --quiet origin HEAD 2>&1
  if ($LASTEXITCODE) { return "GitHub could not be reached, or it no longer accepts the sign-in on this PC. ($answer)" }
  # Only ever adds newer versions. If the history on GitHub was rewritten, this refuses and the old copy stays.
  $answer = git -C $Folder merge --quiet --ff-only FETCH_HEAD 2>&1
  if ($LASTEXITCODE) { return "The notes on GitHub do not follow from this copy, or a file in the backup folder was changed by hand. Nothing here was replaced. ($answer)" }
  $changed = git -C $Folder status --porcelain --untracked-files=no
  if ($changed) { return "Files in the backup folder were changed or deleted by hand: $($changed -join ', ')" }
}

for ($try = 1; $try -le $Tries; $try++) {
  if ($try -gt 1) { Start-Sleep -Seconds $WaitSeconds } # after waking up, the PC may not be online yet
  $problem = Invoke-Copy
  if (-not $problem) { break }
}

if (-not $problem) { Set-Content $good $now.ToString('o'); exit 0 }
if (Test-Path (Split-Path $log)) { Add-Content $log "$($now.ToString('s')) $problem" }
$last = if (Test-Path $good) { [datetime](Get-Content $good) } else { [datetime]::MinValue }
if (($now - $last).TotalDays -ge 3) {
  $since = if ($last -eq [datetime]::MinValue) { 'It has never worked.' } else { "The last good copy is from $($last.ToString('d MMMM yyyy'))." }
  # stays for 12 hours, or until it is closed
  [void](New-Object -ComObject WScript.Shell).Popup("Your notes are not being backed up. $since`n`n$problem", 43200, 'Learning notes backup', 48 + 4096)
}
exit 1
