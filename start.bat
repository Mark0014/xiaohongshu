@echo off
chcp 65001 >nul
echo.
echo ╔════════════════════════════════════════════╗
echo ║   🐰 Longlongtu 豆包AI发送工具            ║
echo ╚════════════════════════════════════════════╝
echo.

:: 检查 Node.js
where node >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
    echo ❌ 未检测到 Node.js，请先安装 Node.js
    echo 下载地址: https://nodejs.org/
    pause
    exit /b 1
)

:: 检查依赖
if not exist "node_modules" (
    echo 📦 正在安装依赖...
    call npm install
    if %ERRORLEVEL% NEQ 0 (
        echo ❌ 依赖安装失败
        pause
        exit /b 1
    )
)

echo 🚀 启动服务器...
echo.
echo 📌 浏览器访问地址: http://localhost:3456
echo 📌 按 Ctrl+C 停止服务
echo.
echo ──────────────────────────────────────
echo 💡 使用说明:
echo   1. 先双击 start-doubao-app.bat 启动可控制的豆包 APP（已登录账号）
echo   2. 浏览器访问 http://localhost:3456
echo   3. 上传参考图片，选择/编辑提示词模板
echo   4. 点击「发送给豆包」，程序自动在豆包 APP 中完成操作
echo   5. 在豆包 APP 窗口中查看生成结果
echo ──────────────────────────────────────
echo.

node server.js

pause
