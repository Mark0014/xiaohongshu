# 小红书自动化发布工具

基于豆包 App CDP 控制 + Playwright 的小红书笔记自动化生成与发布系统。

## 功能

- 控制本地 Windows 豆包 App（Electron/CDP）进行对话。
- 支持上传参考图片并一次性发送提示词。
- 让豆包生成图片，并返回 Web 页面展示、下载、归档。
- 支持给定网页链接（如小红书笔记），自动抓取页面内容图片作为原图。
- 将原图与固定文案提示词再次发给豆包，获取小红书笔记文案并归档。
- 使用生成的图片与文案，自动打开小红书创作者平台发布页，上传图片、填写标题正文并发布。

## 启动

```bash
# 1. 启动豆包 App CDP 模式
start-doubao-app.bat

# 2. 启动服务
npm install
node server.js

# 3. 打开浏览器访问 http://localhost:3456
```

## 目录说明

- `public/`：前端页面
- `server.js`：后端服务与自动化逻辑
- `scripts/`：辅助脚本
- `prompt-templates.json`：提示词模板

## 数据目录（运行后生成）

- `archive/`：归档数据（原图、生成图、提示词、文案、元数据）
- `uploads/`：用户上传的原图
- `fetched/`：从小红书链接抓取的图片
- `generated/`：豆包生成的图片
- `browser-data/`：浏览器持久化数据
- `xhs-browser-data/`：小红书发布页浏览器数据
- `debug/`：调试截图
