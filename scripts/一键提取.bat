@echo off
chcp 65001 >nul
title 抖音实况提取
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 没有找到 Node.js，请先安装：https://nodejs.org/
  pause
  exit /b 1
)

REM 不传参数：程序自己读剪贴板；没有链接会提示粘贴。
REM 不用 %* —— 拖整段分享文案进来会被按空格拆成几十个参数，cmd 逐个当命令执行。
node "%~dp0douyin_live.js"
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
