' Runs Checker with no window. No scheduled task is installed by this file.
Option Explicit
Dim shell, fso, repo
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
repo = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
If Not fso.FolderExists(repo & "\logs") Then fso.CreateFolder(repo & "\logs")
WScript.Quit shell.Run("cmd /c cd /d """ & repo & """ && node scripts\run-checker.js >> logs\checker.log 2>&1", 0, True)
