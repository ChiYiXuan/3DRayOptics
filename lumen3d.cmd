@echo off
setlocal
set "LUMEN3D_HOME=%~dp0Lumen3D"
if "%~1"=="" (
  node "%~dp0lumen3d-skill\scripts\lumen3d.mjs"
  echo.
  pause
  exit /b
)
node "%~dp0lumen3d-skill\scripts\lumen3d.mjs" %*
exit /b %errorlevel%
