@echo off
setlocal
cd /d "%~dp0"

if not exist "snake_server.exe" (
  call build.bat
  if errorlevel 1 exit /b 1
)

echo.
echo  Starting server on http://localhost:8080
echo  (close this window to stop the game)
echo.

start "" http://localhost:8080
snake_server.exe 8080
