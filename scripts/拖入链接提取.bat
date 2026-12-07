@echo off
chcp 65001 >nul
title 抖音实况提取
cd /d "%~dp0"

echo.
echo   先在抖音里点「分享 → 复制链接」，然后按任意键继续。
echo   （程序会自己读剪贴板，不用粘贴）
echo.
pause >nul

"%~dp0douyin_live.exe"

echo.
pause
