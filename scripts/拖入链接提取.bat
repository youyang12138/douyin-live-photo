@echo off
chcp 65001 >nul
title 抖音实况提取 - 拖入链接
cd /d "%~dp0.."
echo 把抖音分享文案或链接拖到本窗口里，然后回车：
echo.
set /p LINK=
if "%LINK%"=="" (
  echo 没输入内容。
  pause
  exit /b 1
)
"%~dp0..\douyin_live.exe" "%LINK%"
echo.
pause
