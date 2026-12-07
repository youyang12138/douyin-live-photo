@echo off
chcp 65001 >nul
title 抖音实况提取
cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 没有找到 Node.js，请先安装：https://nodejs.org/
  pause
  exit /b 1
)

node "%~dp0..\douyin_live.js" %*
set "CODE=%ERRORLEVEL%"
echo.
if "%CODE%"=="0" (
  echo 完成。成品在 out\作品ID\final\ 目录里。
) else (
  echo 运行结束，退出码 %CODE%，请看上方日志。
)
echo.
pause
exit /b %CODE%
