@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"

set "NODE_EXE="
where node.exe >nul 2>&1 && set "NODE_EXE=node.exe"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE (
  echo [错误] 未找到 Node.js，请先安装 Node.js 24 或更高版本。
  echo.
  pause
  exit /b 1
)

echo 正在启动动漫修复工作台...
"%NODE_EXE%" "%~dp0scripts\launch.js" %*
if errorlevel 1 (
  echo.
  echo [错误] 启动失败。请检查 Node.js 24、npm ci 依赖及端口 7865，详细日志见 .tmp\runner.log
  echo.
  pause
  exit /b 1
)
