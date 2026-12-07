@echo off
setlocal
cd /d "%~dp0.."
chcp 65001 >nul
title douyin-live-photo

REM Keep this file ASCII-only. With chcp 65001, cmd.exe mis-seeks inside a .bat
REM that contains multi-byte UTF-8 characters, so REM comments end up being
REM executed as commands and the parser drifts into the middle of a line.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js not found. Install it from https://nodejs.org/
  pause
  exit /b 1
)

REM No arguments are passed: the program reads the clipboard itself and falls
REM back to an interactive prompt. Using %* would split a pasted share text
REM into dozens of arguments and cmd would run each one as a command.
node "%~dp0..\douyin_live.js"
set "CODE=%ERRORLEVEL%"

echo.
if "%CODE%"=="0" (
  echo [OK] Result: out\ID\final\MVIMG_xx.jpg
) else (
  echo [FAILED] exit code %CODE% - see the log above.
)
echo.
pause
exit /b %CODE%
