@echo off
chcp 65001 >nul

echo ╔════════════════════════════════════════════════════════════╗
echo ║  启动豆包 APP 调试模式（复用桌面已登录的豆包窗口）          ║
echo ╚════════════════════════════════════════════════════════════╝
echo.
echo 说明：普通方式打开的豆包 APP 无法被外部程序控制。
echo      此脚本会先关闭当前豆包 APP，再以「调试模式」重新启动，
echo      并保留登录状态。这样程序就能像按键精灵一样操作它。
echo.

set "DOUBAO_EXE=C:\Users\%USERNAME%\AppData\Local\Doubao\Application\app\Doubao.exe"

if not exist "%DOUBAO_EXE%" (
    echo [错误] 未找到豆包 APP，请确认已安装：%DOUBAO_EXE%
    pause
    exit /b 1
)

echo [1/3] 正在关闭现有豆包 APP 进程...
taskkill /F /IM Doubao.exe >nul 2>&1
timeout /t 2 /nobreak >nul

echo [2/3] 正在以调试模式启动豆包 APP...
start "" "%DOUBAO_EXE%" --remote-debugging-port=9223

echo [3/3] 豆包 APP 已启动，请在该窗口中登录并保持打开。
echo        然后回到 http://localhost:3456 点击「发送给豆包」。
echo.
pause
