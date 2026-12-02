Option Explicit
Dim shell, fs, scriptDir, projectDir, nodePath, code
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
scriptDir = fs.GetParentFolderName(WScript.ScriptFullName)
projectDir = fs.GetParentFolderName(scriptDir)
shell.CurrentDirectory = projectDir
nodePath = shell.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
If Not fs.FileExists(nodePath) Then nodePath = "node.exe"
On Error Resume Next
code = shell.Run(Quote(nodePath) & " " & Quote(scriptDir & "\launch.js"), 0, True)
If Err.Number <> 0 Or code <> 0 Then
  MsgBox "Startup failed. Check that Node.js 24 and npm dependencies are installed, port 7865 is available, and see .tmp\runner.log.", vbExclamation, "Waifu Workbench"
  WScript.Quit 1
End If
Function Quote(value)
  Quote = Chr(34) & value & Chr(34)
End Function
