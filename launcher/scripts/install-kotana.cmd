@echo off
setlocal
if "%~1"=="" (
  echo 用法：install-kotana.cmd ^<安装目录^> [--data-from ^<旧安装目录^>]
  exit /b 2
)
set "TARGET=%~1"
shift
"%~dp0node.exe" "%~dp0install-portable.mjs" --source "%~dp0." --target "%TARGET%" %*
exit /b %errorlevel%
