' Runs the daily Google check with no window. Started by the Windows scheduled task
' "BossListers Google Check". Output goes to logs\google-visibility-task.log.
Option Explicit
Dim shell, fso, repo, command
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
If Not fso.FolderExists(repo & "\logs") Then fso.CreateFolder(repo & "\logs")
command = "cmd /c cd /d """ & repo & """ && node scripts\google-visibility-check.js > logs\google-visibility-task.log 2>&1"
WScript.Quit shell.Run(command, 0, True)
