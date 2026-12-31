# Tries dist\ClipCut-Setup.exe on a clean Windows machine. Used by .github\workflows\installer.yml.
# Don't run it on a PC where you use ClipCut: it removes ClipCut at the end.
$ErrorActionPreference = 'Stop'
$setup = Join-Path $PSScriptRoot '..\dist\ClipCut-Setup.exe'
$root = Join-Path $env:LOCALAPPDATA 'ClipCut'
$logs = if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }
$fullPath = $env:Path

function Check($what, $ok) {
  if (-not $ok) { throw "FAILED: $what" }
  Write-Host "ok  $what"
}

function Install($name) {
  $p = Start-Process $setup -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', "/LOG=$logs\$name.log" -Wait -PassThru
  if ($p.ExitCode -ne 0) { Get-Content "$logs\$name.log" -Tail 40 | Out-Host }
  Check "$name finishes (code $($p.ExitCode))" ($p.ExitCode -eq 0)
}

# start the helper the way a browser does and ask how it is
function Ask-Helper {
  $manifest = (Get-ItemProperty 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.ytclip.helper').'(default)'
  $bat = (Get-Content $manifest -Raw | ConvertFrom-Json).path
  $info = New-Object Diagnostics.ProcessStartInfo 'cmd.exe', "/c `"`"$bat`"`""
  $info.UseShellExecute = $false; $info.RedirectStandardInput = $true; $info.RedirectStandardOutput = $true
  $p = [Diagnostics.Process]::Start($info)
  $body = [Text.Encoding]::UTF8.GetBytes('{"type":"get_settings","id":1}')
  $in = $p.StandardInput.BaseStream
  $in.Write([BitConverter]::GetBytes([uint32]$body.Length), 0, 4); $in.Write($body, 0, $body.Length); $in.Flush()
  $reader = New-Object IO.BinaryReader $p.StandardOutput.BaseStream
  $answer = [Text.Encoding]::UTF8.GetString($reader.ReadBytes($reader.ReadInt32())) | ConvertFrom-Json
  $p.StandardInput.Close()
  [void]$p.WaitForExit(15000)
  $answer
}

# 1. a PC with none of the tools: everything is downloaded
$env:Path = "$env:SystemRoot\System32"
Install 'install-clean'
$tools = Get-Content "$root\tools.json" -Raw | ConvertFrom-Json
foreach ($n in 'python', 'yt-dlp', 'ffmpeg', 'ffprobe', 'deno') { Check "$n was downloaded" ($tools.$n.StartsWith($root) -and (Test-Path $tools.$n)) }
$a = Ask-Helper
Check 'the helper answers and finds every tool' ($a.ok -and $a.tools.'yt-dlp' -and $a.tools.ffmpeg -and $a.tools.deno)
Check 'yt-dlp, ffmpeg and Deno start' ($(& $tools.'yt-dlp' --version; $LASTEXITCODE)[-1] -eq 0 -and $(& $tools.ffmpeg -version | Out-Null; $LASTEXITCODE) -eq 0 -and $(& $tools.deno -V | Out-Null; $LASTEXITCODE) -eq 0)

# 2. running Setup again, with Python now on the PC: settings stay, the private Python goes
Set-Content "$root\settings.json" '{"max_res": "720p"}'
$env:Path = $fullPath
Install 'install-again'
$tools = Get-Content "$root\tools.json" -Raw | ConvertFrom-Json
Check "the PC's own Python is used: $($tools.python)" (-not $tools.python.StartsWith($root))
Check 'the private Python is gone' (-not (Test-Path "$root\python"))
$a = Ask-Helper
Check 'the helper answers and kept the settings' ($a.ok -and $a.settings.max_res -eq '720p')

# 3. uninstall
$apps = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ClipCutForYouTube_is1'
Check 'ClipCut is in the Apps list' (Test-Path $apps)
Start-Process "$root\unins000.exe" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES' -Wait
for ($i = 0; $i -lt 20 -and (Test-Path $root); $i++) { Start-Sleep -Milliseconds 500 }
Check 'the folder is gone' (-not (Test-Path $root))
Check 'the browser entries are gone' (-not (Test-Path 'HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.ytclip.helper'))
Check 'the Apps entry is gone' (-not (Test-Path $apps))
