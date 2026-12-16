' Starts the BossListers app on port 3001 with no window, unless it is already running.
' Started by the Windows task "BossListers App" at logon, at 5:55am, and every 5 minutes so the app comes back if it stops.
Option Explicit
Const CANNOT_CONNECT = -2147012867   ' nothing is listening; any other answer, even a slow one, means the app is there
Dim shell, fso, repo, http, problem
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
' Keep the error in a variable before any If: after a failed call, "If Err.Number = 0 And http.status > 0" itself fails,
' and Resume Next then runs the Then part. That made this script quit exactly when the app was off.
On Error Resume Next
Set http = CreateObject("MSXML2.ServerXMLHTTP")
http.setTimeouts 10000, 10000, 10000, 20000
http.open "GET", "http://127.0.0.1:3001/api/health", False
Err.Clear
http.send
problem = Err.Number
On Error GoTo 0
If problem <> CANNOT_CONNECT Then WScript.Quit 0
If Not fso.FolderExists(repo & "\logs") Then fso.CreateFolder(repo & "\logs")
shell.Run "cmd /c cd /d """ & repo & """ && npm run dev >> logs\bosslisters-app.log 2>&1", 0, False
