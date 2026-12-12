' Starts the BossListers app on port 3001 with no window, unless it is already running.
' Started by the Windows task "BossListers App" at logon and at 5:55am daily.
Option Explicit
Dim shell, fso, repo, http
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
On Error Resume Next
Set http = CreateObject("MSXML2.ServerXMLHTTP")
http.setTimeouts 2000, 2000, 2000, 2000
http.open "GET", "http://localhost:3001/", False
http.send
If Err.Number = 0 And http.status > 0 Then WScript.Quit 0
On Error GoTo 0
If Not fso.FolderExists(repo & "\logs") Then fso.CreateFolder(repo & "\logs")
shell.Run "cmd /c cd /d """ & repo & """ && npm run dev >> logs\bosslisters-app.log 2>&1", 0, False
