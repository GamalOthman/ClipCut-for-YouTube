; ClipCut for YouTube - Windows installer (Inno Setup 6.7 or newer, https://jrsoftware.org/isinfo.php)
; Build:  ISCC.exe installer\ClipCut.iss   ->  dist\ClipCut-Setup.exe
;
; Installs for the current Windows user, without admin rights. Python, yt-dlp, ffmpeg and Deno that are
; already on the PC are used when they are good enough; only missing ones are downloaded, from their
; official sources, into %LOCALAPPDATA%\ClipCut. Safe to run again: it updates.

#define AppVersion "2.3.0"
#define Repo "https://github.com/GamalOthman/ClipCut-for-YouTube"
#define PyVersion "3.12.10"
; Fixed by the "key" in the extension's manifest.json
#define ExtensionId "dabeipjbcabghpeneiepbikhbdnolcnc"
#define HostName "com.ytclip.helper"

[Setup]
AppId=ClipCutForYouTube
AppName=ClipCut for YouTube
AppVersion={#AppVersion}
AppVerName=ClipCut for YouTube {#AppVersion}
AppPublisher=GamalOthman
AppPublisherURL={#Repo}
AppSupportURL={#Repo}/issues
AppUpdatesURL={#Repo}/releases/latest
VersionInfoVersion={#AppVersion}
VersionInfoDescription=ClipCut for YouTube Setup
DefaultDirName={localappdata}\ClipCut
UsePreviousAppDir=no
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableWelcomePage=no
PrivilegesRequired=lowest
MinVersion=10.0
ArchitecturesAllowed=x64compatible
; full: the tools come as .zip files
ArchiveExtraction=full
CloseApplications=no
OutputDir=..\dist
OutputBaseFilename=ClipCut-Setup
SetupIconFile=clipcut.ico
UninstallDisplayIcon={app}\clipcut.ico
UninstallDisplayName=ClipCut for YouTube
WizardStyle=modern dynamic
WizardImageFile=wizard-side.png
WizardSmallImageFile=wizard-small.png
SolidCompression=yes

[Messages]
WelcomeLabel1=Welcome to ClipCut for YouTube
WelcomeLabel2=ClipCut saves just the part of a YouTube video you need, right from the player.%n%nIt is meant for openly licensed videos (such as Creative Commons), your own uploads, and videos whose owner lets you save them.%n%nSetup installs a small helper for your Windows account only. It doesn't need admin rights, and you can remove it any time from Windows Settings > Apps.
ReadyLabel1=Here is what Setup will do.
ReadyLabel2a=Click Install to continue, or Cancel to leave your PC as it is.
ReadyLabel2b=Click Install to continue, or Cancel to leave your PC as it is.
ConfirmUninstall=Remove ClipCut, its settings, and the tools Setup downloaded?%n%nYour clips stay, and so do programs you installed yourself.
UninstalledAll=ClipCut was removed from this PC.%n%nLast step: open your browser's Extensions page and click Remove on ClipCut for YouTube.

[InstallDelete]
Type: filesandordirs; Name: "{app}\extension"
Type: filesandordirs; Name: "{app}\helper"
Type: filesandordirs; Name: "{app}\guide"

[Files]
Source: "..\extension\*"; DestDir: "{app}\extension"; Flags: ignoreversion recursesubdirs
Source: "..\helper\*"; DestDir: "{app}\helper"; Excludes: "__pycache__,*.pyc"; Flags: ignoreversion recursesubdirs
Source: "guide\*"; DestDir: "{app}\guide"; Flags: ignoreversion
Source: "clipcut.ico"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\LICENSE"; DestDir: "{app}"; DestName: "LICENSE.txt"; Flags: ignoreversion

[Icons]
Name: "{userprograms}\ClipCut setup guide"; Filename: "{app}\guide\index.html"; IconFilename: "{app}\clipcut.ico"

[Registry]
; tells each browser where the helper is
Root: HKCU; Subkey: "Software\Microsoft\Edge\NativeMessagingHosts\{#HostName}"; ValueType: string; ValueData: "{app}\helper\{#HostName}.json"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Google\Chrome\NativeMessagingHosts\{#HostName}"; ValueType: string; ValueData: "{app}\helper\{#HostName}.json"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\{#HostName}"; ValueType: string; ValueData: "{app}\helper\{#HostName}.json"; Flags: uninsdeletekey

[UninstallDelete]
Type: filesandordirs; Name: "{app}"

[Code]
const
  PythonUrl = 'https://www.python.org/ftp/python/{#PyVersion}/python-{#PyVersion}-embed-amd64.zip';
  YtdlpUrl  = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
  FfmpegUrl = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip';
  DenoUrl   = 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip';
  MinDeno   = '2.3.0';        { oldest Deno that current yt-dlp accepts }
  MinYtdlp  = '2025.11.12';   { first yt-dlp that solves YouTube's puzzle with Deno }

type
  TTool = record
    Path: String;             { the program ClipCut will use }
    Fetch: Boolean;           { not on this PC: download it }
  end;

var
  Python, Ytdlp, Ffmpeg, Ffprobe, Deno: TTool;
  YtdlpPip: Boolean;          { yt-dlp came from pip, so that Python's pip updates it }
  YtdlpUpdate: Boolean;       { yt-dlp is there but should be updated first }
  Scanned, HadClipCut: Boolean;
  Problem: String;            { what went wrong after the files were copied }
  ScanPage: TOutputProgressWizardPage;
  DownloadPage: TDownloadWizardPage;
  ExtractPage: TExtractionWizardPage;
  BrowserPage: TInputOptionWizardPage;
  BrowserIds, BrowserPaths: TStringList;

function CharToOemW(Source: String; Dest: AnsiString): Boolean;
  external 'CharToOemW@user32.dll stdcall setuponly';

function Root(const Name: String): String;
begin
  Result := ExpandConstant('{localappdata}\ClipCut') + Name;
end;

function IsOurs(const Path: String): Boolean;
begin
  Result := Pos(Lowercase(Root('\')), Lowercase(Path)) = 1;
end;

{ ---- looking at what is already on the PC ---- }

{ Runs a program without a window. False if it fails; Line is the last line it printed. }
function Run(const Exe, Params: String; var Line: String): Boolean;
var
  Code, I: Integer;
  Output: TExecOutput;
begin
  Result := False;
  Line := '';
  try
    if ExecAndCaptureOutput(Exe, Params, '', SW_HIDE, ewWaitUntilTerminated, Code, Output) and (Code = 0) then begin
      Result := True;
      for I := 0 to GetArrayLength(Output.StdOut) - 1 do
        if Trim(Output.StdOut[I]) <> '' then Line := Trim(Output.StdOut[I]);
    end;
  except
    Log(GetExceptionMessage);
  end;
  Log(Format('%s %s -> %s', [Exe, Params, Line]));
end;

{ First real program with this name on PATH: skips Microsoft Store shortcuts and ClipCut's own copies }
function FindOnPath(const Name: String): String;
var
  Rest, Dir: String;
  P: Integer;
begin
  Result := '';
  Rest := GetEnv('PATH') + ';' + ExpandConstant('{localappdata}\Microsoft\WinGet\Links') + ';' + GetEnv('USERPROFILE') + '\.deno\bin;';
  repeat
    P := Pos(';', Rest);
    Dir := RemoveBackslashUnlessRoot(RemoveQuotes(Trim(Copy(Rest, 1, P - 1))));
    Delete(Rest, 1, P);
    if (Dir <> '') and (Pos('\windowsapps', Lowercase(Dir)) = 0) and not IsOurs(Dir + '\') and FileExists(AddBackslash(Dir) + Name) then
      Result := AddBackslash(Dir) + Name;
  until (Result <> '') or (Rest = '');
end;

function PythonWorks(const Exe: String): Boolean;
var
  Line: String;
begin
  Result := (Exe <> '') and FileExists(Exe) and
    Run(Exe, '-c "import sys, json, subprocess, ssl, winreg, msvcrt; print(int(sys.version_info >= (3, 8)))"', Line) and (Line = '1');
end;

function DenoWorks(const Exe: String): Boolean;
var
  Found, Needed: Int64;
  Line: String;
begin
  { "deno eval" is slow to start; "-V" prints "deno 2.5.6" }
  Result := (Exe <> '') and FileExists(Exe) and Run(Exe, '-V', Line) and (Pos('deno ', Line) = 1) and
    StrToVersion(Trim(Copy(Line, 6, 20)), Found) and StrToVersion(MinDeno, Needed) and (ComparePackedVersion(Found, Needed) >= 0);
end;

{ The Python whose pip installed this yt-dlp (...\PythonXX\Scripts\yt-dlp.exe), or '' }
function PipPython(const Exe: String): String;
begin
  Result := AddBackslash(ExtractFileDir(ExtractFileDir(Exe))) + 'python.exe';
  if (CompareText(ExtractFileName(ExtractFileDir(Exe)), 'Scripts') <> 0) or not FileExists(Result) then Result := '';
end;

procedure UseOwn(var Tool: TTool; const Name: String; Works: Boolean);
begin
  Tool.Path := Root(Name);
  Tool.Fetch := not Works;
end;

procedure ScanPython;
var
  Launcher, Line: String;
begin
  Python.Path := FindOnPath('python.exe');
  if PythonWorks(Python.Path) then Exit;
  Launcher := FindOnPath('py.exe');
  if (Launcher <> '') and Run(Launcher, '-3 -c "import sys; print(sys.executable)"', Line) and PythonWorks(Line) then begin
    Python.Path := Line;
    Exit;
  end;
  UseOwn(Python, '\python\python.exe', PythonWorks(Root('\python\python.exe')));
end;

procedure ScanYtdlp;
var
  Version, Line: String;
begin
  Ytdlp.Path := FindOnPath('yt-dlp.exe');
  if (Ytdlp.Path <> '') and Run(Ytdlp.Path, '--version', Version) then begin
    YtdlpPip := PipPython(Ytdlp.Path) <> '';
    YtdlpUpdate := (CompareStr(Version, MinYtdlp) < 0) or
      (YtdlpPip and not Run(PipPython(Ytdlp.Path), '-c "import yt_dlp_ejs"', Line));
    Exit;
  end;
  UseOwn(Ytdlp, '\bin\yt-dlp.exe', Run(Root('\bin\yt-dlp.exe'), '--version', Version));
  YtdlpUpdate := not Ytdlp.Fetch;
end;

procedure ScanFfmpeg;
var
  Line: String;
begin
  Ffmpeg.Path := FindOnPath('ffmpeg.exe');
  Ffprobe.Path := FindOnPath('ffprobe.exe');
  if (Ffprobe.Path <> '') and (Ffmpeg.Path <> '') and Run(Ffmpeg.Path, '-version', Line) then Exit;
  UseOwn(Ffmpeg, '\bin\ffmpeg.exe', FileExists(Root('\bin\ffmpeg.exe')) and FileExists(Root('\bin\ffprobe.exe')));
  UseOwn(Ffprobe, '\bin\ffprobe.exe', not Ffmpeg.Fetch);
end;

procedure ScanDeno;
begin
  Deno.Path := FindOnPath('deno.exe');
  if not DenoWorks(Deno.Path) then
    UseOwn(Deno, '\bin\deno.exe', DenoWorks(Root('\bin\deno.exe')));
end;

procedure Scan;
begin
  if Scanned then Exit;
  ScanPage.Show;
  try
    ScanPage.SetText('Python (runs the helper)', '');
    ScanPage.SetProgress(0, 4);
    ScanPython;
    ScanPage.SetText('yt-dlp (downloads the video)', '');
    ScanPage.SetProgress(1, 4);
    ScanYtdlp;
    ScanPage.SetText('ffmpeg (joins and cuts video)', '');
    ScanPage.SetProgress(2, 4);
    ScanFfmpeg;
    ScanPage.SetText('Deno (needed by yt-dlp for YouTube)', '');
    ScanPage.SetProgress(3, 4);
    ScanDeno;
    Scanned := True;
  finally
    ScanPage.Hide;
  end;
end;

{ ---- the wizard's own pages ---- }

procedure AddBrowser(const Id, Caption, Exe, ProgId, DefaultProgId: String);
var
  Path, Key: String;
begin
  Key := 'Software\Microsoft\Windows\CurrentVersion\App Paths\' + Exe;
  if not RegQueryStringValue(HKCU, Key, '', Path) and not RegQueryStringValue(HKLM64, Key, '', Path) and
     not RegQueryStringValue(HKLM32, Key, '', Path) then Exit;
  Path := RemoveQuotes(Path);
  if not FileExists(Path) then Exit;
  BrowserIds.Add(Id);
  BrowserPaths.Add(Path);
  BrowserPage.Add(Caption);
  if (BrowserIds.Count = 1) or (Pos(ProgId, DefaultProgId) = 1) then
    BrowserPage.SelectedValueIndex := BrowserIds.Count - 1;
end;

procedure InitializeWizard;
var
  DefaultProgId: String;
begin
  HadClipCut := FileExists(Root('\extension\manifest.json'));
  ScanPage := CreateOutputProgressPage('Checking your PC', 'Setup looks for tools you already have, so it downloads only what is missing.');
  DownloadPage := CreateDownloadPage('Downloading', 'Setup is getting the missing tools from their official sources.', nil);
  DownloadPage.ShowBaseNameInsteadOfUrl := True;
  ExtractPage := CreateExtractionPage('Unpacking', 'This can take a minute.', nil);

  BrowserIds := TStringList.Create;
  BrowserPaths := TStringList.Create;
  BrowserPage := CreateInputOptionPage(wpInstalling, 'One last step in your browser', 'Which browser do you use for YouTube?',
    'Click Next and a short guide with pictures opens in that browser. To use ClipCut in another browser too, follow the same guide there.', True, False);
  RegQueryStringValue(HKCU, 'Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice', 'ProgId', DefaultProgId);
  AddBrowser('edge', 'Microsoft Edge', 'msedge.exe', 'MSEdge', DefaultProgId);
  AddBrowser('chrome', 'Google Chrome', 'chrome.exe', 'Chrome', DefaultProgId);
  AddBrowser('brave', 'Brave', 'brave.exe', 'Brave', DefaultProgId);
end;

function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := (PageID = BrowserPage.ID) and ((BrowserIds.Count = 0) or (Problem <> ''));
end;

procedure OpenGuide;
var
  Url, Query: String;
  I, Code: Integer;
begin
  Url := Root('\guide\index.html');
  if BrowserIds.Count = 0 then begin
    ShellExec('open', Url, '', '', SW_SHOWNORMAL, ewNoWait, Code);
    Exit;
  end;
  I := BrowserPage.SelectedValueIndex;
  Query := '?browser=' + BrowserIds[I];
  if HadClipCut then Query := Query + '&update=1';
  StringChangeEx(Url, '\', '/', True);
  StringChangeEx(Url, '%', '%25', True);
  StringChangeEx(Url, '#', '%23', True);
  StringChangeEx(Url, ' ', '%20', True);
  Exec(BrowserPaths[I], '"file:///' + Url + Query + '"', '', SW_SHOWNORMAL, ewNoWait, Code);
end;

function NextButtonClick(CurPageID: Integer): Boolean;
begin
  Result := True;
  if CurPageID = wpWelcome then Scan;
  if (CurPageID = BrowserPage.ID) and not WizardSilent then OpenGuide;
end;

procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID <> wpFinished then Exit;
  if Problem <> '' then begin
    WizardForm.FinishedHeadingLabel.Caption := 'ClipCut isn''t ready yet';
    WizardForm.FinishedLabel.Caption := Problem + #13#10#13#10 + 'Please run ClipCut Setup again. If it keeps happening, report it at {#Repo}/issues';
  end else begin
    WizardForm.FinishedHeadingLabel.Caption := 'ClipCut is installed';
    WizardForm.FinishedLabel.Caption := 'Follow the guide in your browser to finish. After that, open a YouTube video: the scissors icon is in the player bar.' + #13#10#13#10 +
      'You can open the guide again from the Start menu: ClipCut setup guide.';
  end;
end;

procedure Describe(const Tool: TTool; const Name, Size: String; var Have, Get: String);
begin
  if Tool.Fetch then Get := Get + '      ' + Name + ', ' + Size + #13#10
  else Have := Have + '      ' + Name + ': ' + Tool.Path + #13#10;
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo, MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
var
  Have, Get: String;
begin
  Scan;
  Describe(Python, 'Python', '11 MB from python.org', Have, Get);
  Describe(Ytdlp, 'yt-dlp', '18 MB from github.com/yt-dlp', Have, Get);
  Describe(Ffmpeg, 'ffmpeg', '200 MB from github.com/yt-dlp', Have, Get);
  Describe(Deno, 'Deno', '40 MB from github.com/denoland', Have, Get);
  Result := 'Install ClipCut in:' + NewLine + Space + Root('') + NewLine;
  if Get <> '' then Result := Result + NewLine + 'Download these tools into the same folder:' + NewLine + Get;
  if Have <> '' then Result := Result + NewLine + 'Use these tools, already on your PC:' + NewLine + Have;
  if YtdlpUpdate then Result := Result + NewLine + 'Update yt-dlp to the newest version.' + NewLine;
  if HadClipCut then Result := Result + NewLine + 'Stop any ClipCut download that is running now.' + NewLine;
  Result := Result + NewLine + 'Your YouTube sign-in stays on this PC. ClipCut uses it only to download from YouTube.';
end;

{ ---- installing ---- }

{ Stops the helper and any download it started, so files can be replaced or removed }
procedure StopHelper;
var
  Locator, Service, Found, Process: Variant;
  I: Integer;
  Path, Command: String;
begin
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('.', 'root\cimv2');
    Found := Service.ExecQuery('SELECT * FROM Win32_Process WHERE Name LIKE "python%" OR Name = "yt-dlp.exe" OR Name = "ffmpeg.exe" OR Name = "deno.exe"');
    for I := 0 to Found.Count - 1 do begin
      Process := Found.ItemIndex(I);
      Path := '';
      Command := '';
      if not VarIsNull(Process.ExecutablePath) then Path := Process.ExecutablePath;
      if not VarIsNull(Process.CommandLine) then Command := Process.CommandLine;
      if IsOurs(Path) or (Pos('ytclip_host.py', Command) > 0) then Process.Terminate();
    end;
    Sleep(500);
  except
    Log('Could not look for a running helper: ' + GetExceptionMessage);
  end;
end;

procedure UpdateYtdlp;
var
  Line: String;
begin
  ScanPage.SetText('Updating yt-dlp...', '');
  ScanPage.SetProgress(1, 2);
  ScanPage.Show;
  try
    if YtdlpPip then Run(PipPython(Ytdlp.Path), '-m pip install --upgrade "yt-dlp[default]"', Line)
    else Run(Ytdlp.Path, '-U', Line);
    { someone else's copy that stays too old: use our own instead }
    if not IsOurs(Ytdlp.Path) and (not Run(Ytdlp.Path, '--version', Line) or (CompareStr(Line, MinYtdlp) < 0)) then begin
      YtdlpPip := False;
      UseOwn(Ytdlp, '\bin\yt-dlp.exe', Run(Root('\bin\yt-dlp.exe'), '--version', Line));
    end;
  finally
    ScanPage.Hide;
  end;
end;

procedure Fetch(const Tool: TTool; const Url, Name: String);
begin
  { kept in the temporary folder until Setup closes, so trying again continues where it stopped }
  if Tool.Fetch and not FileExists(ExpandConstant('{tmp}\') + Name) then DownloadPage.Add(Url, Name, '');
end;

procedure Unpack(const Tool: TTool; const Name, Folder: String);
begin
  if Tool.Fetch then ExtractPage.Add(ExpandConstant('{tmp}\') + Name, ExpandConstant('{tmp}\') + Folder, False);
end;

{ Pascal Script loses an exception that passes through "finally", so these two catch it first and return its text }
function DownloadAll: String;
begin
  Result := '';
  DownloadPage.Show;
  try
    try
      DownloadPage.Download;
    except
      Result := GetExceptionMessage;
    end;
  finally
    DownloadPage.Hide;
  end;
end;

function ExtractAll: String;
begin
  Result := '';
  ExtractPage.Show;
  try
    try
      ExtractPage.Extract;
    except
      Result := GetExceptionMessage;
    end;
  finally
    ExtractPage.Hide;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  Scan;
  StopHelper;
  if YtdlpUpdate then UpdateYtdlp;

  if Python.Fetch or Ytdlp.Fetch or Ffmpeg.Fetch or Deno.Fetch then begin
    DownloadPage.Clear;
    Fetch(Python, PythonUrl, 'python.zip');
    Fetch(Ytdlp, YtdlpUrl, 'yt-dlp.exe');
    Fetch(Deno, DenoUrl, 'deno.zip');
    Fetch(Ffmpeg, FfmpegUrl, 'ffmpeg.zip');
    Result := DownloadAll;
  end;
  if (Result = '') and (Python.Fetch or Ffmpeg.Fetch or Deno.Fetch) then begin
    ExtractPage.Clear;
    Unpack(Python, 'python.zip', 'python');
    Unpack(Deno, 'deno.zip', 'deno');
    Unpack(Ffmpeg, 'ffmpeg.zip', 'ffmpeg');
    Result := ExtractAll;
  end;
  if Result <> '' then begin
    Log('Getting the tools failed: ' + Result);
    Result := 'Some tools couldn''t be downloaded, so nothing was installed.' + #13#10#13#10 + Result + #13#10#13#10 +
      'Office networks sometimes block these downloads. Check your connection or try another network, such as a phone hotspot, then run ClipCut Setup again.';
  end;
end;

procedure MoveInto(const Source, DestDir: String);
var
  Dest: String;
begin
  Dest := AddBackslash(DestDir) + ExtractFileName(Source);
  ForceDirectories(DestDir);
  DeleteFile(Dest);
  if not RenameFile(Source, Dest) and not CopyFile(Source, Dest, False) then
    RaiseException('Couldn''t save ' + Dest);
end;

procedure PlaceTools;
var
  Tmp: String;
  Rec: TFindRec;
begin
  Tmp := ExpandConstant('{tmp}\');
  if Python.Fetch and FindFirst(Tmp + 'python\*', Rec) then begin
    repeat
      if Rec.Attributes and FILE_ATTRIBUTE_DIRECTORY = 0 then MoveInto(Tmp + 'python\' + Rec.Name, Root('\python'));
    until not FindNext(Rec);
    FindClose(Rec);
  end;
  if Ytdlp.Fetch then MoveInto(Tmp + 'yt-dlp.exe', Root('\bin'));
  if Deno.Fetch then MoveInto(Tmp + 'deno\deno.exe', Root('\bin'));
  if Ffmpeg.Fetch then begin
    MoveInto(Tmp + 'ffmpeg\ffmpeg.exe', Root('\bin'));
    MoveInto(Tmp + 'ffmpeg\ffprobe.exe', Root('\bin'));
  end;
  { copies an earlier Setup downloaded that aren't needed any more }
  if not IsOurs(Python.Path) then DelTree(Root('\python'), True, True, True);
  if not IsOurs(Ytdlp.Path) then DeleteFile(Root('\bin\yt-dlp.exe'));
  if not IsOurs(Deno.Path) then DeleteFile(Root('\bin\deno.exe'));
  if not IsOurs(Ffmpeg.Path) then begin
    DeleteFile(Root('\bin\ffmpeg.exe'));
    DeleteFile(Root('\bin\ffprobe.exe'));
  end;
end;

function Quote(Text: String): String;
begin
  StringChangeEx(Text, '\', '\\', True);
  Result := '"' + Text + '"';
end;

procedure SaveJson(const FileName, Text: String);
var
  Lines: TArrayOfString;
begin
  SetArrayLength(Lines, 1);
  Lines[0] := Text;
  if not SaveStringsToUTF8FileWithoutBOM(FileName, Lines, False) then RaiseException('Couldn''t save ' + FileName);
end;

{ cmd.exe reads .bat files in the console code page, so non-English folder names need this }
procedure SaveBat(const FileName, Text: String);
var
  Oem: AnsiString;
begin
  Oem := StringOfChar(#0, Length(Text) * 2 + 1);
  CharToOemW(Text, Oem);
  Oem := Copy(Oem, 1, Pos(#0, Oem) - 1);
  if not SaveStringToFile(FileName, Oem, False) then RaiseException('Couldn''t save ' + FileName);
end;

procedure WriteConfig;
var
  Update: String;
begin
  if YtdlpPip then Update := Quote(PipPython(Ytdlp.Path)) + ', "-m", "pip", "install", "--upgrade", "yt-dlp[default]"'
  else Update := Quote(Ytdlp.Path) + ', "-U"';
  { the helper reads tools.json to know which programs to use }
  SaveJson(Root('\tools.json'), '{"python": ' + Quote(Python.Path) + ', "yt-dlp": ' + Quote(Ytdlp.Path) + ', "ytdlp_update": [' + Update +
    '], "ffmpeg": ' + Quote(Ffmpeg.Path) + ', "ffprobe": ' + Quote(Ffprobe.Path) + ', "deno": ' + Quote(Deno.Path) + '}');
  SaveJson(Root('\helper\{#HostName}.json'), '{"name": "{#HostName}", "description": "ClipCut for YouTube helper", "path": ' +
    Quote(Root('\helper\run_helper.bat')) + ', "type": "stdio", "allowed_origins": ["chrome-extension://{#ExtensionId}/"]}');
  { the supplied run_helper.bat starts ClipCut's own Python }
  if not IsOurs(Python.Path) then
    SaveBat(Root('\helper\run_helper.bat'), '@echo off' + #13#10 + '"' + Python.Path + '" "%~dp0ytclip_host.py" %*' + #13#10);
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Line: String;
begin
  if CurStep <> ssPostInstall then Exit;
  try
    PlaceTools;
    WriteConfig;
    if not Run(Python.Path, '-B -c "import sys; sys.path.insert(0, sys.argv[1]); import ytclip_engine; print(1)" "' + Root('\helper') + '"', Line) then
      RaiseException('The helper doesn''t start with this Python: ' + Python.Path);
  except
    Problem := GetExceptionMessage;
    Log('Problem: ' + Problem);
  end;
end;

function GetCustomSetupExitCode: Integer;
begin
  Result := 0;
  if Problem <> '' then Result := 10;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then StopHelper;
end;
