' Runs the Morning Run with no window. Started by the Windows scheduled task "BossListers Morning Run".
Option Explicit
Dim shell, fso, repo
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
If Not fso.FolderExists(repo & "\logs") Then fso.CreateFolder(repo & "\logs")
WScript.Quit shell.Run("cmd /c cd /d """ & repo & """ && node scripts\run-morning-run.js >> logs\morning-run.log 2>&1", 0, True)
