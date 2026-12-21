; jEditor's installer (Inno Setup 6). Built by scripts/build.ps1:
;   iscc /DAppVersion=1.18.1 /DPublishDir=..\dist\publish /DOutputDir=..\dist installer\jEditor.iss
;
; Installs for the current user only, so it never asks for admin rights:
; the app goes in %LOCALAPPDATA%\Programs\jEditor, the shortcut in the
; user's Start menu, and the uninstall entry in HKCU. jEditor's own data
; (%LOCALAPPDATA%\jEditor: settings, recent orders, caches) is kept when
; uninstalling or updating.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef PublishDir
  #define PublishDir "..\dist\publish"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist"
#endif

[Setup]
; Always a log (%TEMP%\Setup Log …, or /LOG=), for an update that goes wrong
SetupLogging=yes
; Never change AppId: it's how an update finds the installed copy
AppId={{3DE12F63-EDF7-4FD0-B174-E0BD0FA2421E}
AppName=jEditor
AppVersion={#AppVersion}
AppVerName=jEditor {#AppVersion}
AppPublisher=jEditor
VersionInfoVersion={#AppVersion}
PrivilegesRequired=lowest
DefaultDirName={autopf}\jEditor
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableReadyPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
OutputDir={#OutputDir}
OutputBaseFilename=jEditor-Setup-{#AppVersion}
SetupIconFile=..\src\jEditor.ico
UninstallDisplayIcon={app}\jEditor.exe
UninstallDisplayName=jEditor
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; (PrepareToInstall, below, has seen to jEditor by then; this is for anything
; else using its files. [Run] opens jEditor again, so Windows doesn't too)
CloseApplications=force
RestartApplications=no

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
; The UI is replaced as a whole on update, so no old file lingers
Type: filesandordirs; Name: "{app}\app"

[UninstallDelete]
Type: files; Name: "{app}\*.aside-*"
Type: files; Name: "{app}\twain32\*.aside-*"

[Files]
Source: "{#PublishDir}\jEditor.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PublishDir}\app\*"; DestDir: "{app}\app"; Flags: ignoreversion recursesubdirs createallsubdirs
; Scanning (NAPS2.Sdk, LGPL-2.1): its DLLs, its 32-bit TWAIN helper and license, beside the exe
Source: "{#PublishDir}\NAPS2.*"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#PublishDir}\licenses\*"; DestDir: "{app}\licenses"; Flags: ignoreversion
; The engine (jeditor_engine.dll) and the libraries it loads (libheif, libde265:
; LGPL, beside it so they can be replaced; their licenses are in licenses\)
Source: "{#PublishDir}\*.dll"; Excludes: "NAPS2.*"; DestDir: "{app}"; Flags: ignoreversion skipifsourcedoesntexist
; The 32-bit TWAIN helper (the scanner's own auto-size)
Source: "{#PublishDir}\twain32\*"; DestDir: "{app}\twain32"; Flags: ignoreversion

[Icons]
Name: "{autoprograms}\jEditor"; Filename: "{app}\jEditor.exe"
Name: "{autodesktop}\jEditor"; Filename: "{app}\jEditor.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\jEditor.exe"; Description: "{cm:LaunchProgram,jEditor}"; Flags: nowait postinstall skipifsilent
; An update started from jEditor (/RELAUNCH=1) opens it again when done
Filename: "{app}\jEditor.exe"; Flags: nowait; Check: Relaunch

[Code]
// jEditor holds this mutex while it runs (Program.cs). An update started
// from jEditor runs silently while jEditor closes itself, and waits for it in
// PrepareToInstall; run by hand, it asks for jEditor to be closed.
function WaitForJEditor(Silent: Boolean): Boolean;
var
  Waited: Integer;
begin
  Result := True;
  Waited := 0;
  while CheckForMutexes('jEditor.Windows.App') do
  begin
    if Silent then
    begin
      if Waited >= 60 then begin Result := False; exit; end;
      Sleep(500);
      Waited := Waited + 1;
    end
    else if MsgBox('jEditor is open. Close it, then click OK.', mbInformation, MB_OKCANCEL) = IDCANCEL then
    begin
      Result := False;
      exit;
    end;
  end;
end;

function InitializeSetup(): Boolean;
begin
  Result := WizardSilent or WaitForJEditor(False);
end;

function InitializeUninstall(): Boolean;
begin
  Result := WaitForJEditor(UninstallSilent);
end;

function Relaunch(): Boolean;
begin
  Result := WizardSilent and (ExpandConstant('{param:RELAUNCH|0}') = '1');
end;

// jEditor lets go of its mutex a moment before it has really exited, and
// a running exe or a loaded DLL can't be replaced: an update that started
// copying then failed and rolled back. So the files are waited for too.
// A file is free once it can be opened by us alone.
function IsFree(const Path: String): Boolean;
var
  S: TFileStream;
begin
  Result := True;
  if not FileExists(Path) then exit;
  try
    S := TFileStream.Create(Path, fmOpenReadWrite or fmShareExclusive);
    S.Free;
  except
    Result := False;
  end;
end;

// The first of the files matching Pattern (in Dir) that's in use, or ''
function BusyMatch(const Dir, Pattern: String): String;
var
  F: TFindRec;
  Sub: String;
begin
  Result := '';
  Sub := ExtractFilePath(Pattern);
  if FindFirst(Dir + '\' + Pattern, F) then
  try
    repeat
      // (.aside-: moved out of the way by MoveAside)
      if (F.Attributes and FILE_ATTRIBUTE_DIRECTORY = 0) and (Pos('.aside-', F.Name) = 0) and not IsFree(Dir + '\' + Sub + F.Name) then
      begin
        Result := Sub + F.Name;
        exit;
      end;
    until not FindNext(F);
  finally
    FindClose(F);
  end;
end;

// jEditor.exe, the 32-bit scan helper (if a scan left it running), the
// scanning files (NAPS2.*) and the engine's DLLs
function BusyFile(const Dir: String): String;
begin
  Result := BusyMatch(Dir, 'jEditor.exe');
  if Result = '' then Result := BusyMatch(Dir, 'twain32\*');
  if Result = '' then Result := BusyMatch(Dir, 'NAPS2.*');
  if Result = '' then Result := BusyMatch(Dir, '*.dll');
end;

// Waits up to HalfSeconds for every file to be free. -> the one that isn't
function WaitForFiles(const Dir: String; HalfSeconds: Integer): String;
var
  Waited: Integer;
begin
  Waited := 0;
  Result := BusyFile(Dir);
  while (Result <> '') and (Waited < HalfSeconds) do
  begin
    Sleep(500);
    Waited := Waited + 1;
    Result := BusyFile(Dir);
  end;
end;

procedure TaskKill(const Args: String);
var
  Code: Integer;
begin
  if Exec(ExpandConstant('{sys}\taskkill.exe'), Args, '', SW_HIDE, ewWaitUntilTerminated, Code) then
    Log('taskkill ' + Args + ': ' + IntToStr(Code))
  else
    Log('taskkill ' + Args + ' didn''t run: ' + SysErrorMessage(Code));
end;

// The jEditors (and scan helpers) running from Dir: asked to close, or ended
// (Force). Only from Dir, so a portable copy elsewhere is left alone, and
// without admin only this user's can be. Never taskkill /T: an update's
// setup was started by jEditor, so it would be ended along with it.
procedure CloseJEditor(const Dir: String; Force: Boolean);
var
  Locator, Service, List, Process: Variant;
  I, Id: Integer;
  Path, How: String;
begin
  How := '';
  if Force then How := '/F ';
  try
    Locator := CreateOleObject('WbemScripting.SWbemLocator');
    Service := Locator.ConnectServer('.', 'root\CIMV2');
    List := Service.ExecQuery('SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE Name = "jEditor.exe" OR Name = "jEditor.Twain32.exe" OR Name LIKE "NAPS2.%"');
    for I := 0 to List.Count - 1 do
    begin
      Process := List.ItemIndex(I);
      if VarIsNull(Process.ExecutablePath) then continue;
      Path := Process.ExecutablePath;
      Id := Process.ProcessId;
      if CompareText(Copy(Path, 1, Length(Dir) + 1), Dir + '\') = 0 then
        TaskKill(How + '/PID ' + IntToStr(Id));
    end;
  except
    Log('Couldn''t list what''s running: ' + GetExceptionMessage);
    if Force then TaskKill('/F /FI "USERNAME eq ' + GetUserNameString + '" /IM jEditor.exe');
  end;
end;

var
  AsideFrom, AsideTo: array of String;

// A process Windows can't end (a driver holds it) keeps its files, but
// they can be renamed: the new ones go in beside them. Cleared away by
// ClearAside, now or at a later update
function MoveAside(const Path: String): Boolean;
var
  I, N: Integer;
  Aside: String;
begin
  Result := False;
  for I := 1 to 20 do
  begin
    Aside := Path + '.aside-' + IntToStr(I);
    if FileExists(Aside) then continue;
    Result := RenameFile(Path, Aside);
    if Result then
    begin
      Log('Moved aside: ' + Path);
      N := GetArrayLength(AsideFrom);
      SetArrayLength(AsideFrom, N + 1);
      SetArrayLength(AsideTo, N + 1);
      AsideFrom[N] := Path;
      AsideTo[N] := Aside;
    end;
    exit;
  end;
end;

procedure ClearAside(const Dir: String);
begin
  DelTree(Dir + '\*.aside-*', False, True, False);
  DelTree(Dir + '\twain32\*.aside-*', False, True, False);
end;

// The update didn't go in after all: jEditor's files go back
procedure RestoreAside();
var
  I: Integer;
begin
  for I := 0 to GetArrayLength(AsideFrom) - 1 do
    if not FileExists(AsideFrom[I]) then RenameFile(AsideTo[I], AsideFrom[I]);
end;

// jEditor closes by itself for an update. What's still there after 5 s (one
// opened a second time, say) is asked to close, and can still ask about its
// changes; after 60 s it's ended; and if even that doesn't free its files,
// they're moved out of the way.
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Dir, Busy: String;
begin
  Result := '';
  Dir := ExpandConstant('{app}');
  if not DirExists(Dir) then exit;
  ClearAside(Dir);
  Busy := WaitForFiles(Dir, 10);
  if Busy <> '' then
  begin
    Log('Still in use after 5 s: ' + Busy + '. Asking jEditor to close');
    CloseJEditor(Dir, False);
    Busy := WaitForFiles(Dir, 110);
  end;
  if Busy <> '' then
  begin
    Log('Still in use after 60 s: ' + Busy + '. Ending jEditor');
    CloseJEditor(Dir, True);
    Busy := WaitForFiles(Dir, 10);
  end;
  while (Busy <> '') and MoveAside(Dir + '\' + Busy) do
    Busy := BusyFile(Dir);
  if Busy <> '' then
    Result := 'Another program is using ' + Busy + '. Restarting the computer frees it.';
end;

var
  Installed: Boolean;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    Installed := True;
    ClearAside(ExpandConstant('{app}'));
  end;
end;

// An update from jEditor that didn't install: jEditor (the version that was
// there) opens again and says so, with this log
procedure DeinitializeSetup();
var
  Code: Integer;
  Exe: String;
begin
  if Installed then exit;
  RestoreAside();
  if not Relaunch() then exit;
  try
    Exe := ExpandConstant('{app}\jEditor.exe');
    if FileExists(Exe) then
      Exec(Exe, '--update-failed "' + ExpandConstant('{log}') + '"', '', SW_SHOWNORMAL, ewNoWait, Code);
  except
    // Not far enough to know where jEditor is: nothing to open
  end;
end;
