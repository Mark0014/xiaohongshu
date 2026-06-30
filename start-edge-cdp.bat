@echo off
chcp 65001 >nul

echo ╔════════════════════════════════════════════════════════════╗
echo ║  启动 Edge 远程调试模式（复用桌面已登录的 Edge 窗口）        ║
echo ╚════════════════════════════════════════════════════════════╝
echo.
echo 说明：普通方式打开的 Edge 无法被外部程序控制。
echo      此脚本会先关闭当前 Edge，再以「调试模式」重新启动，
echo      并自动打开豆包页面。这样登录状态会保留，程序也能控制它。
echo.

set "EDGE_EXE=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
set "USER_DATA_DIR=%LOCALAPPDATA%\Microsoft\Edge\User Data"

if not exist "%EDGE_EXE%" (
    set "EDGE_EXE=C:\Program Files\Microsoft\Edge\Application\msedge.exe"
)

if not exist "%EDGE_EXE%" (
    echo [错误] 未找到 Edge 浏览器，请手动定位 msedge.exe
    pause
    exit /b 1
)

echo [1/3] 正在关闭现有 Edge 进程...
taskkill /F /IM msedge.exe >nul 2>&1
timeout /t 2 /nobreak >nul

echo [2/3] 正在以调试模式启动 Edge...
start "" "%EDGE_EXE%" --remote-debugging-port=9222 --user-data-dir="%USER_DATA_DIR%" --no-first-run --no-default-browser-check https://www.doubao.com/chat/

echo [3/3] Edge 已启动，请在该窗口中登录豆包并保持打开。
echo        然后回到 http://localhost:3456 点击「发送给豆包」。
echo.
pause
