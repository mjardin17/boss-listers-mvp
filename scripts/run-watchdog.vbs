' Runs the BossListers self-healing watchdog with no window.
' Started by the Windows scheduled task "BossListers Watchdog".
' Logs live under %LOCALAPPDATA%\BossListers (never in the repo).
Option Explicit
Dim shell, fso, repo, localAppData, logDir, bootstrapLog, cmd, code
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
localAppData = shell.ExpandEnvironmentStrings("%LOCALAPPDATA%")
If localAppData = "" Or localAppData = "%LOCALAPPDATA%" Then
  localAppData = shell.ExpandEnvironmentStrings("%USERPROFILE%") & "\AppData\Local"
End If
logDir = localAppData & "\BossListers"
If Not fso.FolderExists(logDir) Then fso.CreateFolder(logDir)
bootstrapLog = logDir & "\watchdog-bootstrap.log"
cmd = "cmd /c cd /d """ & repo & """ && node scripts\watchdog.js >> """ & bootstrapLog & """ 2>&1"
code = shell.Run(cmd, 0, True)
WScript.Quit code
