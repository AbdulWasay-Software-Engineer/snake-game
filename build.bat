@echo off
setlocal

set "GPP=C:\msys64\ucrt64\bin\g++.exe"
if not exist "%GPP%" set "GPP=g++"

echo ============================================
echo  Building NEON SNAKE engine (C++) ...
echo  compiler: %GPP%
echo ============================================

"%GPP%" -O2 -std=c++17 -static -o snake_server.exe cpp\snake_server.cpp -lws2_32

if errorlevel 1 (
  echo.
  echo BUILD FAILED
  pause
  exit /b 1
)

echo.
echo BUILD OK  -^>  snake_server.exe
