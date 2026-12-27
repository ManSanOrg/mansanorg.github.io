# Copies a notes repository to a normal folder on this PC, with its full history. Windows runs it every day.
#   First time:  git clone -c core.autocrlf=false -c core.longpaths=true https://github.com/OWNER/REPOSITORY "FOLDER"
#   Every day:   $run = New-ScheduledTaskAction -Execute powershell.exe -Argument '-NoProfile -WindowStyle Hidden -File "PATH\backup.ps1" -Folder "FOLDER"'
#                $how = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
#                Register-ScheduledTask 'Learning notes backup' -Action $run -Settings $how -Trigger (New-ScheduledTaskTrigger -Daily -At 12:00)
param([Parameter(Mandatory)][string]$Folder, [int]$Tries = 3, [int]$WaitSeconds = 300)

$env:GIT_TERMINAL_PROMPT = '0'; $env:GCM_INTERACTIVE = 'never' # nobody is there to answer a sign-in window
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { } # for file names in other alphabets
$inside = Join-Path $Folder '.git'
$log = Join-Path $inside 'backup.log'
$good = Join-Path $inside 'last-good-backup'
$copying = Join-Path $inside 'copy-in-progress'
$now = Get-Date

function Invoke-Git { # gives up when GitHub sends nothing for a minute
  $lines = git.exe -C $Folder -c core.quotepath=false -c http.lowSpeedLimit=1 -c http.lowSpeedTime=60 -c user.name=backup -c user.email=backup@localhost @args 2>&1
  ($lines | ForEach-Object { "$_" } | Where-Object { $_ -ne 'System.Management.Automation.RemoteException' }) -join "`n" # that is an empty line
}

function Invoke-Copy { # returns what went wrong, or nothing
  if (-not (Test-Path $inside)) { return "The backup folder $Folder is missing." }
  if (-not (Get-Command git.exe -ErrorAction SilentlyContinue)) { return 'Windows cannot find Git, the program that makes the copy.' }
  Get-ChildItem $inside -Filter *.lock -Recurse | Where-Object LastWriteTime -lt $now.AddHours(-1) | Remove-Item # left by a copy that was cut off

  $answer = Invoke-Git fetch --quiet origin HEAD
  if ($LASTEXITCODE) { return "GitHub could not be reached, or it no longer accepts the sign-in on this PC. ($answer)" }
  $answer = Invoke-Git merge-base --is-ancestor HEAD FETCH_HEAD
  if ($LASTEXITCODE) { return "The history on GitHub was rewritten, so it does not follow from this copy. Nothing here was replaced. $answer" }

  $cutOff = Test-Path $copying
  if ($cutOff) { # the folder is half old and half new: count it as new, then swap whatever is not (kept in git stash)
    [void](Invoke-Git reset --quiet FETCH_HEAD)
    [void](Invoke-Git stash push --quiet)
    Add-Content $log "$($now.ToString('s')) Finished a copy that was cut off."
  }
  $changed = Invoke-Git status --porcelain --untracked-files=no
  if ($changed -and -not $cutOff) { return "Files in the backup folder were changed or deleted by hand, or are open in another program: $changed" }
  Set-Content $copying 'If this file stays, the last copy was cut off.'
  $answer = Invoke-Git merge --quiet --ff-only FETCH_HEAD

  # Success is what the folder shows, not what the commands said.
  $left = Invoke-Git status --porcelain --untracked-files=no
  $here = Invoke-Git rev-parse HEAD
  if ($left -or $here -notmatch '^[0-9a-f]{40,}$' -or $here -ne (Invoke-Git rev-parse FETCH_HEAD)) {
    return "The copy could not be finished. Another program may have a file in the backup folder open. $answer $left"
  }
  Remove-Item $copying
}

for ($try = 1; $try -le $Tries; $try++) {
  if ($try -gt 1) { Start-Sleep -Seconds $WaitSeconds } # after waking up, the PC may not be online yet
  $problem = Invoke-Copy
  if (-not $problem) { break }
}

if (-not $problem) { Set-Content $good $now.ToString('o'); exit 0 }
if (Test-Path $inside) { Add-Content $log "$($now.ToString('s')) $problem" }
$last = $null
try { $last = [datetime]::Parse((Get-Content $good -ErrorAction Stop), [cultureinfo]::InvariantCulture, 'RoundtripKind').ToLocalTime() } catch { } # missing or damaged
if ($last -gt $now) { $last = $null } # the clock was wrong that day
if (-not $last -or ($now.Date - $last.Date).Days -ge 3) {
  $since = if ($last) { "The last good copy is from $($last.ToString('d MMMM yyyy'))." } else { 'There is no record of a good copy.' }
  # stays for 12 hours, or until it is closed
  [void](New-Object -ComObject WScript.Shell).Popup("Your notes are not being backed up. $since`n`n$problem", 43200, 'Learning notes backup', 48 + 4096)
}
exit 1
