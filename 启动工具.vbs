Option Explicit
Dim shell, fs, code
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
code = shell.Run("wscript.exe " & Chr(34) & fs.GetParentFolderName(WScript.ScriptFullName) & "\scripts\launch.vbs" & Chr(34), 0, True)
WScript.Quit code
