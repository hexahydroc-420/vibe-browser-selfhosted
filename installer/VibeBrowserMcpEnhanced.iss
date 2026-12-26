; Vibe Browser MCP Enhanced — Inno Setup 7 Installer Script
; Builds a per-user (no admin required) Windows GUI installer that unpacks the
; sanitized overlay + scripts, installs upstream @vibebrowser/mcp@0.3.6 via npm,
; applies the enhanced overlay, and registers Start Menu helpers.

#ifndef AppVersion
  #define AppVersion "0.3.6.20261227"
#endif
#ifndef BaseMcpVersion
  #define BaseMcpVersion "0.3.6"
#endif

#define AppName "Vibe Browser MCP Enhanced"
#define AppPublisher "hexahydroc-420 (Unofficial Community Overlay)"
#define AppURL "https://github.com/hexahydroc-420/vibe-browser-mcp-enhanced"
#define OfficialExtURL "https://vibebrowser.app"

[Setup]
AppId={{8D6B4F7A-6C4E-4B18-9F3D-2A8D5E4C9A11}
AppName={#AppName}
AppVersion={#AppVersion}
AppVerName={#AppName} {#AppVersion}
AppPublisher={#AppPublisher}
AppPublisherURL={#AppURL}
AppSupportURL={#AppURL}/issues
AppUpdatesURL={#AppURL}/releases
DefaultDirName={localappdata}\vibe-browser-mcp-enhanced
DefaultGroupName={#AppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
OutputDir=dist
OutputBaseFilename=VibeBrowserMcpEnhanced-Setup-{#BaseMcpVersion}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
LicenseFile=..\LICENSE
UninstallDisplayName={#AppName}
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "japanese"; MessagesFile: "compiler:Languages\Japanese.isl"

[CustomMessages]
english.TaskApplyOverlay=Install standalone dependencies and runtime (derived from @vibebrowser/mcp@{#BaseMcpVersion}, requires Node.js 20+)
japanese.TaskApplyOverlay=独立パッケージ依存関係とランタイムを導入する（@vibebrowser/mcp@{#BaseMcpVersion} 由来・Node.js 20+ 必須）
english.TaskDesktopIcon=Create a Desktop shortcut to start the local HTTP MCP server
japanese.TaskDesktopIcon=デスクトップにローカル HTTP MCP 起動ショートカットを作成する
english.RunOpenExt=Open the official Vibe Browser extension page (install into Edge Beta / Chrome)
japanese.RunOpenExt=公式 Vibe Browser 拡張機能ページをブラウザで開く（Edge Beta / Chrome へ導入）
english.RunStartMcp=Start Vibe Browser MCP Enhanced local HTTP server (http://127.0.0.1:8788/mcp)
japanese.RunStartMcp=Vibe Browser MCP Enhanced ローカル HTTP サーバーを起動する (http://127.0.0.1:8788/mcp)
english.NodeMissingMsg=Node.js (node.exe) was not found in PATH.%nYou can still unpack the files now, then install Node.js 20+ and run scripts\install-overlay.ps1 later.%n%nContinue installation?
japanese.NodeMissingMsg=PATH に Node.js (node.exe) が見つかりませんでした。%nこのままファイルを展開し、後から Node.js 20 以上を導入して scripts\install-overlay.ps1 を実行することも可能です。%n%nインストールを続行しますか？
english.StatusApplying=Installing standalone runtime dependencies and building runtime manifest...
japanese.StatusApplying=独立ランタイム依存関係の導入とマニフェスト作成中...

[Tasks]
Name: "applyoverlay"; Description: "{cm:TaskApplyOverlay}"; Flags: checkedonce
Name: "desktopicon"; Description: "{cm:TaskDesktopIcon}"; Flags: unchecked

[Files]
Source: "..\overlay\dist\*"; DestDir: "{app}\overlay\dist"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\scripts\*"; DestDir: "{app}\scripts"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\optional\*"; DestDir: "{app}\optional"; Flags: ignoreversion recursesubdirs createallsubdirs; Excludes: "node_modules\*,dist\*"
Source: "..\package.json"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\NOTICE"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\README_ja.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\LICENSE"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\Start Vibe Browser MCP Enhanced (Local HTTP)"; Filename: "powershell.exe"; Parameters: "-NoExit -ExecutionPolicy Bypass -File ""{app}\scripts\Start-LocalHttpMcp.ps1"" -InstallDir ""{app}"""; WorkingDir: "{app}"
Name: "{group}\Check Local Health"; Filename: "powershell.exe"; Parameters: "-NoExit -ExecutionPolicy Bypass -Command ""node '{app}\scripts\Check-VibeLocalHealth.mjs'"""; WorkingDir: "{app}"
Name: "{group}\Lower Background Browser Priority"; Filename: "powershell.exe"; Parameters: "-ExecutionPolicy Bypass -File ""{app}\scripts\Set-VibeBackgroundPriority.ps1"""; WorkingDir: "{app}"
Name: "{group}\Re-apply Overlay"; Filename: "powershell.exe"; Parameters: "-NoExit -ExecutionPolicy Bypass -File ""{app}\scripts\install-overlay.ps1"" -InstallDir ""{app}"""; WorkingDir: "{app}"
Name: "{group}\Official Vibe Browser Extension"; Filename: "{#OfficialExtURL}"
Name: "{group}\README (Japanese)"; Filename: "{app}\README_ja.md"
Name: "{group}\README (English)"; Filename: "{app}\README.md"
Name: "{group}\Uninstall {#AppName}"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Start Vibe Browser MCP Enhanced"; Filename: "powershell.exe"; Parameters: "-NoExit -ExecutionPolicy Bypass -File ""{app}\scripts\Start-LocalHttpMcp.ps1"" -InstallDir ""{app}"""; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -File ""{app}\scripts\install-overlay.ps1"" -InstallDir ""{app}"" -BaseVersion ""{#BaseMcpVersion}"""; WorkingDir: "{app}"; StatusMsg: "{cm:StatusApplying}"; Flags: runhidden waituntilterminated; Tasks: applyoverlay
Filename: "{#OfficialExtURL}"; Description: "{cm:RunOpenExt}"; Flags: shellexec postinstall skipifsilent
Filename: "powershell.exe"; Parameters: "-NoExit -ExecutionPolicy Bypass -File ""{app}\scripts\Start-LocalHttpMcp.ps1"" -InstallDir ""{app}"""; WorkingDir: "{app}"; Description: "{cm:RunStartMcp}"; Flags: nowait postinstall skipifsilent unchecked

[UninstallDelete]
Type: filesandordirs; Name: "{app}\dist"
Type: filesandordirs; Name: "{app}\node_modules"
Type: files; Name: "{app}\package.json"
Type: files; Name: "{app}\package-lock.json"

[Code]
function IsNodeAvailable(): Boolean;
var
  ResultCode: Integer;
begin
  Result := Exec('cmd.exe', '/C where node >nul 2>&1', '', SW_HIDE, ewWaitUntilTerminated, ResultCode) and (ResultCode = 0);
end;

function InitializeSetup(): Boolean;
begin
  Result := True;
  if not WizardSilent and not IsNodeAvailable() then
  begin
    if MsgBox(CustomMessage('NodeMissingMsg'), mbConfirmation, MB_YESNO) = IDNO then
      Result := False;
  end;
end;
