@echo off
setlocal
cd /d "%~dp0.."
chcp 65001 >nul
title douyin-live-photo

REM Keep this file ASCII-only. With chcp 65001, cmd.exe mis-seeks inside a .bat
REM that contains multi-byte UTF-8 characters, so REM comments end up being
REM executed as commands and the parser drifts into the middle of a line.

echo.
echo   1. In Douyin tap Share - Copy link
echo   2. Then press any key here - the program reads the clipboard itself
echo.
pause >nul

"%~dp0..\douyin_live.exe"
set "CODE=%ERRORLEVEL%"

echo.
pause
exit /b %CODE%
