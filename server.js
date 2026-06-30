const express = require('express');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const multer = require('multer');
const { chromium } = require('playwright');
const { v4: uuidv4 } = require('uuid');

const app = express();
const PORT = 3456;
const DOUBAO_CDP_PORT = 9223;

// 小红书自动发布配置（持久化登录态）
const XHS_USER_DATA_DIR = path.join(__dirname, 'xhs-browser-data');
const XHS_PUBLISH_URL = 'https://creator.xiaohongshu.com/publish/publish';

if (!fs.existsSync(XHS_USER_DATA_DIR)) fs.mkdirSync(XHS_USER_DATA_DIR, { recursive: true });

// ==================== 小红书文案固定提示词 ====================
const COPY_PROMPT = `一、全局固定硬性规则（所有套图永久通用，无需改动）
1. 画风文风定位：温柔清醒人间清醒女性成长干货风，治愈温和无尖锐说教，口语化闺蜜聊天语气，适配女生自我提升赛道
2. 排版格式标准：全文均匀搭配贴合主题的柔和小emoji，短句分段，段落简短清爽，适配手机竖屏阅读，禁止大段密集文字
3. 强制仿写规则：严格参考用户上传的整套参考图文，复刻原版笔记核心立意、共情叙事逻辑、温柔治愈情绪基调仿写，不脱离原图内容内核，不照搬原文文字
4. 完整输出内容清单（一次性全部产出，缺一不可）
① 自动提炼图文核心主题：先自主读取、总结全套图片里全部文字、清单、观点，生成1个精准核心主题词，作为全文创作根基
② 3组差异化小红书爆款标题：依托自动提炼的主题生成，包含封面大字标题+笔记首页标题，自带数字、痛点、情绪类流量关键词，吸睛抓眼球
③ 完整笔记正文（150-250字，三段式固定结构）
- 钩子开头：搭配氛围感emoji抛出大众痛点，快速留住浏览用户
- 中段共鸣解读：结合图片全部干货清单拆解普通人高频踩坑行为，输出自爱、松弛、拒绝内耗的正向价值观
- 暖心结尾升华：简短总结，传递接纳自我、提升魅力的治愈观点
④ 配套流量标签：8-10个垂直标签，混合高流量泛标签+赛道精准小众标签
5. 文字约束：emoji适量分布不堆砌，行文细腻有共鸣，完全贴合小红书平台阅读调性
三、末尾强制执行约束指令
1. 第一步优先解析全套图片内全部文字内容，自动总结提炼精准核心主题，所有标题、正文创作全部围绕自主提取的主题展开；
2. 全套标题、正文均为原创仿写，不直接复制参考图原文；标题强化数字、痛点、反差感提升平台流量；
3. 正文共情氛围感拉满，所有内容紧扣图片提取的干货清单，不凭空编造无关内容；
4. 话题标签贴合女性成长、自我提升赛道，兼顾算法推送流量与精准受众。
根据我上面提供的图片，按照这个提示词生成`;

// 中间件
app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// 目录配置
const UPLOADS_DIR = path.join(__dirname, 'uploads');
const GENERATED_DIR = path.join(__dirname, 'generated');
const ARCHIVE_DIR = path.join(__dirname, 'archive');
const FETCHED_DIR = path.join(__dirname, 'fetched');
const DEBUG_DIR = path.join(__dirname, 'debug');
const TEMPLATES_PATH = path.join(__dirname, 'prompt-templates.json');

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
if (!fs.existsSync(GENERATED_DIR)) fs.mkdirSync(GENERATED_DIR, { recursive: true });
if (!fs.existsSync(ARCHIVE_DIR)) fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
if (!fs.existsSync(FETCHED_DIR)) fs.mkdirSync(FETCHED_DIR, { recursive: true });
if (!fs.existsSync(DEBUG_DIR)) fs.mkdirSync(DEBUG_DIR, { recursive: true });

app.use('/generated', express.static(GENERATED_DIR));
app.use('/archive', express.static(ARCHIVE_DIR));
app.use('/fetched', express.static(FETCHED_DIR));
app.use('/debug', express.static(DEBUG_DIR));

// ==================== 小红书文案解析（从豆包返回文案中提取标题和正文） ====================

function parseCopyText(copyText) {
    if (!copyText || !copyText.trim()) {
        return { title: '', body: '' };
    }

    let text = copyText.trim();

    // 去掉原始提示词（取「根据我上面提供的图片，按照这个提示词生成」之后的内容）
    const splitIdx = text.lastIndexOf('根据我上面提供的图片，按照这个提示词生成');
    if (splitIdx >= 0) {
        text = text.substring(splitIdx + '根据我上面提供的图片，按照这个提示词生成'.length).trim();
    }

    // 1. 提取标题：优先匹配 "3组标题" 区域，取第一组中的笔记标题（比封面大字更短，更适合做标题）
    let title = '';
    const titleSectionMatch = text.match(/(?:②3组|②3 组|②三组|3组差异化|3 组差异化|②\s*3\s*组)[^\n]*[\s\S]*?(?=③完整笔记|③完整正文|③正文|③|$)/);
    if (titleSectionMatch) {
        const titleSection = titleSectionMatch[0];
        const homeTitleMatch = titleSection.match(/笔记标题[：:]\s*([^\n]+)/);
        const coverTitleMatch = titleSection.match(/封面大字[：:]\s*([^\n]+)/);
        const titleSource = homeTitleMatch ? homeTitleMatch[1] : (coverTitleMatch ? coverTitleMatch[1] : '');
        if (titleSource) {
            title = titleSource.trim();
            // 如果标题包含 "｜" 或 "|"，取第一个部分（通常是更吸睛的短标题）
            if (title.includes('｜') || title.includes('|')) {
                title = title.split(/[｜|]/).map(p => p.trim()).filter(Boolean)[0] || title;
            }
        }
    }

    // 兜底：如果上面没提取到，尝试通用标题模式
    if (!title) {
        const titlePatterns = [
            /笔记标题[：:]\s*([^\n]+)/,
            /封面大字[：:]\s*([^\n]+)/,
            /(?:标题[1一①]|第[1一①]组|标题[1一①]：)[：:\s]*([^\n]+)/,
        ];
        for (const pattern of titlePatterns) {
            const match = text.match(pattern);
            if (match && match[1]) {
                title = match[1].trim();
                break;
            }
        }
    }

    // 小红书标题限制 20 个字符
    if (title.length > 20) {
        title = title.substring(0, 20);
    }

    // 2. 提取正文：匹配「完整笔记正文」到「配套流量标签」之间的内容
    let body = '';
    const bodyMatch = text.match(/(?:完整笔记正文|正文|笔记正文)[（(]?[^）)]*[）)]?[：:\s]*([\s\S]*?)(?=配套流量标签|流量标签|话题标签|④|$)/i);
    if (bodyMatch && bodyMatch[1]) {
        body = bodyMatch[1].trim();
    }

    // 3. 提取标签并追加到正文末尾
    const tagsMatch = text.match(/(?:配套流量标签|流量标签|话题标签|标签)[：:\s]*([\s\S]*?)(?=\n\n|$)/i);
    if (tagsMatch && tagsMatch[1]) {
        const tags = tagsMatch[1].trim();
        if (tags) body = body + '\n\n' + tags;
    }

    // 清理正文：移除多余的 markdown 标题标记，压缩空行
    body = body
        .replace(/^#+\s+/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    // 小红书正文限制约 1000 字
    if (body.length > 1000) {
        body = body.substring(0, 1000);
    }

    // 如果标题仍为空，从正文第一行取
    if (!title) {
        const firstLine = text.split('\n').find(line => line.trim() && !line.trim().startsWith('①') && !line.trim().startsWith('②'));
        if (firstLine) title = firstLine.trim().substring(0, 20);
    }

    return { title, body };
}

// ==================== 豆包 Windows APP 配置 ====================

function getDoubaoExecutablePath() {
    const localAppData = process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE || 'C:\\Users\\Default', 'AppData', 'Local');
    const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
    const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const candidates = [
        path.join(localAppData, 'Doubao', 'Application', 'app', 'Doubao.exe'),
        path.join(programFiles, 'Doubao', 'Application', 'app', 'Doubao.exe'),
        path.join(programFilesX86, 'Doubao', 'Application', 'app', 'Doubao.exe')
    ];
    for (const p of candidates) {
        if (fs.existsSync(p)) return p;
    }
    return null;
}

function isDoubaoAppRunning() {
    try {
        const { execSync } = require('child_process');
        const output = execSync('tasklist /FI "IMAGENAME eq Doubao.exe" /NH', { encoding: 'utf8', windowsHide: true });
        return output.toLowerCase().includes('doubao.exe');
    } catch (e) {
        return false;
    }
}

function isCDPPortOpen(port) {
    return new Promise((resolve) => {
        const net = require('net');
        const socket = new net.Socket();
        socket.setTimeout(2000);
        socket.once('connect', () => { socket.destroy(); resolve(true); });
        socket.once('error', () => resolve(false));
        socket.once('timeout', () => { socket.destroy(); resolve(false); });
        socket.connect(port, '127.0.0.1');
    });
}

function getAppConfig() {
    const appExe = getDoubaoExecutablePath();
    return {
        useApp: !!appExe,
        appExe,
        appRunning: isDoubaoAppRunning(),
        cdpPort: DOUBAO_CDP_PORT,
        cdpCommand: appExe
            ? `"${appExe}" --remote-debugging-port=${DOUBAO_CDP_PORT}`
            : null
    };
}

// Multer配置 - 上传参考图片
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, UPLOADS_DIR);
    },
    filename: (req, file, cb) => {
        cb(null, `${Date.now()}-${file.originalname}`);
    }
});
const upload = multer({
    storage,
    limits: { fileSize: 20 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('只接受图片文件'));
        }
    }
});

// 文件上传接口
app.post('/api/upload', upload.array('images', 20), (req, res) => {
    try {
        const files = req.files || [];
        const fileInfos = files.map(f => ({
            originalName: f.originalname,
            path: f.path,
            url: `/uploads/${f.filename}`
        }));
        res.json({ success: true, files: fileInfos });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.use('/uploads', express.static(UPLOADS_DIR));

// 网页链接抓图接口
app.post('/api/fetch-url-images', async (req, res) => {
    const { url } = req.body;
    if (!url || !url.trim()) {
        return res.status(400).json({ success: false, error: '请提供有效的网页链接' });
    }

    try {
        const files = await fetchUrlImages(url.trim());
        if (files.length === 0) {
            return res.status(400).json({ success: false, error: '未从该链接中提取到可用的内容图片，请检查链接是否可访问，或尝试手动上传。' });
        }
        res.json({ success: true, files, count: files.length });
    } catch (err) {
        console.error('[URL抓图] 失败:', err.message);
        res.status(500).json({ success: false, error: `抓图失败：${err.message}` });
    }
});

// 登录/APP 状态查询
app.get('/api/auth-status', async (req, res) => {
    const cdpOpen = await isCDPPortOpen(DOUBAO_CDP_PORT);
    const config = getAppConfig();
    let authenticated = false;

    if (cdpOpen && config.appRunning) {
        try {
            const browser = await chromium.connectOverCDP(`http://127.0.0.1:${DOUBAO_CDP_PORT}`);
            let chatPage = null;
            for (const c of browser.contexts()) {
                for (const p of c.pages()) {
                    if (p.url().includes('doubao-chat/chat')) {
                        chatPage = p;
                        break;
                    }
                }
                if (chatPage) break;
            }
            if (chatPage) {
                const status = await detectLoginStatus(chatPage);
                authenticated = status === 'ready';
            }
            await browser.close();
        } catch (err) {
            console.warn('[auth-status] 检测登录状态失败:', err.message);
        }
    }

    res.json({
        success: true,
        authenticated,
        cdpOpen,
        appRunning: config.appRunning,
        app: config
    });
});

// APP 信息查询
app.get('/api/app-info', (req, res) => {
    res.json({ success: true, app: getAppConfig() });
});

// 清除已保存的登录会话（保留函数但已无用）
app.post('/api/clear-auth', (req, res) => {
    res.json({ success: true, message: '当前版本不再保存登录状态，直接复用豆包 APP' });
});

// ==================== 归档管理 ====================

app.get('/api/archives', (req, res) => {
    try {
        const archives = loadArchiveList();
        res.json({ success: true, archives });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.get('/api/archives/:id', (req, res) => {
    try {
        const archiveId = req.params.id;
        const archiveRoot = path.join(ARCHIVE_DIR, archiveId);
        const metadataPath = path.join(archiveRoot, 'metadata.json');
        if (!fs.existsSync(metadataPath)) {
            return res.status(404).json({ success: false, error: '归档不存在' });
        }
        const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
        res.json({ success: true, archive: metadata });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==================== 提示词模板管理 ====================

const DEFAULT_TEMPLATES = [
    {
        id: 'default-longlongtu',
        name: 'Longlongtu 默认风格',
        content: `请分析我上传的参考图片，仿照这组图片的风格、色调、版式，重新生成一组竖版9:16小红书图文。

全局风格要求（必须严格遵守）：
1. 画面尺寸：竖版9:16小红书图文，高清干净无噪点，极简ins治愈干货版式，留白充足，无多余贴纸、花纹、杂乱装饰。
2. 色彩规范：全套统一低饱和暖米杏奶油纯色背景，无渐变、杂色、刺眼亮色；文字配色固定——主标题粗黑大字，正文浅棕细体，知识点序号为蓝色圆形白底数字标签。
3. IP卡通统一规范：固定形象「龙龙兔」，极简单线条扁平卡通，白兔本体+小巧浅金龙角，圆润软萌轮廓、浅粉腮红，整套所有页面兔子画风完全统一，仅根据页面内容更换姿态；不使用厚涂、3D、复杂渐变上色。
4. 署名强制统一：每一张图片底部角落添加纤细小字署名「Longlongtu」，位置、字体大小全程不变。
5. 字体排版规则：大标题加粗放大醒目，正文文字大小统一、行间距舒适，分点内容整齐对齐，系列视觉高度统一。

请根据参考图片和我要表达的内容，生成整套图片。`,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
    }
];

function loadTemplates() {
    try {
        if (fs.existsSync(TEMPLATES_PATH)) {
            const data = JSON.parse(fs.readFileSync(TEMPLATES_PATH, 'utf8'));
            if (Array.isArray(data) && data.length > 0) return data;
        }
    } catch (err) {
        console.warn('[模板] 读取模板文件失败:', err.message);
    }
    return JSON.parse(JSON.stringify(DEFAULT_TEMPLATES));
}

function saveTemplates(templates) {
    fs.writeFileSync(TEMPLATES_PATH, JSON.stringify(templates, null, 2));
}

if (!fs.existsSync(TEMPLATES_PATH)) {
    saveTemplates(DEFAULT_TEMPLATES);
}

app.get('/api/prompt-templates', (req, res) => {
    try {
        res.json({ success: true, templates: loadTemplates() });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.post('/api/prompt-templates', (req, res) => {
    try {
        const { name, content, id } = req.body;
        if (!name || !content) {
            return res.status(400).json({ success: false, error: '模板名称和内容不能为空' });
        }
        const templates = loadTemplates();
        const now = new Date().toISOString();
        if (id) {
            const idx = templates.findIndex(t => t.id === id);
            if (idx === -1) return res.status(404).json({ success: false, error: '模板不存在' });
            templates[idx] = { ...templates[idx], name, content, updatedAt: now };
            saveTemplates(templates);
            res.json({ success: true, template: templates[idx] });
        } else {
            const newTemplate = { id: uuidv4(), name, content, createdAt: now, updatedAt: now };
            templates.push(newTemplate);
            saveTemplates(templates);
            res.json({ success: true, template: newTemplate });
        }
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

app.delete('/api/prompt-templates/:id', (req, res) => {
    try {
        const templates = loadTemplates();
        const filtered = templates.filter(t => t.id !== req.params.id);
        if (filtered.length === templates.length) {
            return res.status(404).json({ success: false, error: '模板不存在' });
        }
        saveTemplates(filtered);
        res.json({ success: true, message: '模板已删除' });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// 获取小红书文案提示词
app.get('/api/copy-prompt', (req, res) => {
    res.json({ success: true, prompt: COPY_PROMPT });
});

// ==================== 核心API：发送图片+提示词给豆包APP ====================

// 可复用的发送函数：新建会话 → 上传图片 → 填入提示词 → 点击发送
async function sendToDoubaoChat(page, imagePaths, promptText) {
    // 点击「新建会话」
    await clickNewChat(page);

    // 找到输入框
    const inputBox = await findInputBox(page);
    if (!inputBox) {
        throw new Error('无法找到豆包聊天输入框');
    }

    // 先清空输入框，避免残留内容
    await inputBox.click().catch(() => {});
    await inputBox.fill('').catch(() => {});
    await inputBox.evaluate(el => {
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
            el.value = '';
        } else {
            el.innerHTML = '';
        }
    }).catch(() => {});
    await page.waitForTimeout(300);

    // 先上传参考图片
    if (imagePaths && imagePaths.length > 0) {
        await uploadReferenceImages(page, imagePaths, inputBox);
        await page.waitForTimeout(1500);
        await waitForInputImages(page, inputBox, 10000);
    }

    // 再把光标移到输入框末尾，填入提示词（一次性填充，避免逐字/逐行触发）
    await focusInputAfterImages(page, inputBox);
    const text = promptText.trim();
    try {
        await inputBox.fill(text);
    } catch (err) {
        console.warn('[发送] fill 失败，回退到 evaluate:', err.message);
        await inputBox.evaluate((el, text) => {
            if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
                el.value = text;
            } else {
                el.innerHTML = text.replace(/\n/g, '<br>');
            }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
        }, text);
    }
    await page.waitForTimeout(500);

    // 点击一次发送按钮
    const sent = await clickSendButton(page);
    if (!sent) {
        await page.keyboard.press('Enter');
    }

    return inputBox;
}

// ==================== 文本提取（用于小红书文案） ====================

async function extractLatestResponseText(page) {
    return await page.evaluate(() => {
        // 策略1：查找 markdown 渲染的内容（豆包回复通常以 markdown 渲染）
        const markdownSelectors = [
            '[class*="receive"] [class*="markdown"]',
            '[class*="markdown-body"]',
            '[class*="flow-markdown"]',
            '[class*="message"] [class*="markdown"]',
            '[class*="chat"] [class*="markdown"]',
            '[class*="content"] [class*="markdown"]',
        ];

        for (const sel of markdownSelectors) {
            const els = document.querySelectorAll(sel);
            if (els.length > 0) {
                const lastEl = els[els.length - 1];
                const text = (lastEl.innerText || lastEl.textContent || '').trim();
                if (text.length > 20) return text;
            }
        }

        // 策略2：查找消息内容元素
        const contentSelectors = [
            '[class*="receive-message"]',
            '[class*="message-content"]',
            '[class*="bubble-content"]',
            '[class*="chat-content"]',
            '[class*="answer-content"]',
            '[class*="response-content"]',
        ];

        for (const sel of contentSelectors) {
            const els = document.querySelectorAll(sel);
            if (els.length > 0) {
                const lastEl = els[els.length - 1];
                const text = (lastEl.innerText || lastEl.textContent || '').trim();
                if (text.length > 50) return text;
            }
        }

        // 策略3：在主内容区查找最后一个大文本块
        const allDivs = document.querySelectorAll('div');
        let bestText = '';
        for (const div of allDivs) {
            if (div.tagName === 'INPUT' || div.tagName === 'TEXTAREA' || div.tagName === 'BUTTON') continue;
            const text = (div.innerText || '').trim();
            if (text.length > 200 && text.length > bestText.length) {
                let childMaxLen = 0;
                for (const child of div.children) {
                    const childText = (child.innerText || '').trim();
                    if (childText.length > childMaxLen) childMaxLen = childText.length;
                }
                if (childMaxLen < text.length * 0.7) {
                    bestText = text;
                }
            }
        }

        return bestText;
    });
}

async function waitForGeneratedText(page, options = {}) {
    const { timeout = 180000 } = options;
    const start = Date.now();

    console.log('[文案生成] 等待豆包返回文案...');

    let lastText = '';
    let stableCount = 0;
    const STABLE_THRESHOLD = 3; // 连续3次检查文本不变 = 生成完成（约6秒）
    const POLL_INTERVAL = 2000;

    while (Date.now() - start < timeout) {
        const currentText = await extractLatestResponseText(page);

        if (currentText && currentText.length > 30) {
            if (currentText === lastText) {
                stableCount++;
                console.log(`[文案生成] 文本稳定 ${stableCount}/${STABLE_THRESHOLD}，长度: ${currentText.length}`);
                if (stableCount >= STABLE_THRESHOLD) {
                    return currentText;
                }
            } else {
                stableCount = 0;
                lastText = currentText;
                console.log(`[文案生成] 文本更新中，当前长度: ${currentText.length}`);
            }
        }

        await page.waitForTimeout(POLL_INTERVAL);
    }

    console.log('[文案生成] 等待超时，返回最后获取的文本');
    return lastText || '';
}

app.post('/api/generate', async (req, res) => {
    const { images, prompt } = req.body;

    if (!images || images.length === 0) {
        return res.status(400).json({ success: false, error: '请先上传至少1张参考图片' });
    }
    if (!prompt || !prompt.trim()) {
        return res.status(400).json({ success: false, error: '提示词不能为空' });
    }

    const validPaths = images.filter(p => fs.existsSync(p));
    if (validPaths.length === 0) {
        return res.status(400).json({ success: false, error: '上传的图片文件不存在，请重新上传' });
    }

    // 1. 检查豆包 APP 的 CDP 端口
    const cdpOpen = await isCDPPortOpen(DOUBAO_CDP_PORT);
    if (!cdpOpen) {
        const config = getAppConfig();
        const appExe = config.appExe || 'C:\\Users\\%USERNAME%\\AppData\\Local\\Doubao\\Application\\app\\Doubao.exe';
        return res.status(400).json({
            success: false,
            error: '未检测到豆包 APP 远程调试端口。请先关闭豆包 APP，然后运行以下命令重新启动：',
            command: `"${appExe}" --remote-debugging-port=${DOUBAO_CDP_PORT}`,
            hint: '启动后登录豆包 APP，保持窗口打开，再点击「发送给豆包」。也可以直接双击 start-doubao-app.bat。'
        });
    }

    // 2. 连接豆包 APP
    let browser = null;
    try {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${DOUBAO_CDP_PORT}`);
    } catch (err) {
        return res.status(500).json({ success: false, error: `连接豆包 APP 失败：${err.message}` });
    }

    try {
        // 3. 找到豆包 APP 的聊天页面
        let page = null;
        const contexts = browser.contexts();
        for (const ctx of contexts) {
            for (const p of ctx.pages()) {
                const url = p.url();
                if (url.includes('doubao-chat/chat')) {
                    page = p;
                    break;
                }
            }
            if (page) break;
        }

        if (!page) {
            return res.status(400).json({
                success: false,
                error: '在豆包 APP 中未找到聊天页面。请先启动豆包 APP 并等待加载完成。'
            });
        }

        // 4. 把页面切到前台
        await page.bringToFront();
        await page.waitForTimeout(500);

        // 4.5 检查是否处于登录态
        const loginStatus = await detectLoginStatus(page);
        if (loginStatus === 'need_login') {
            return res.status(400).json({
                success: false,
                error: '豆包 APP 尚未登录。请先在豆包 APP 窗口中登录，再点击发送。'
            });
        }

        // 5. 第一步：发送原图 + 图片生成提示词
        const { waitResult = true, timeout = 120000, generateCopy = true, publishXhs = false, safeMode = false } = req.body;
        console.log('[步骤1/3] 发送图片生成请求...');
        await sendToDoubaoChat(page, validPaths, prompt);

        // 6. 记录发送前已存在的生成图片 URL，作为 baseline
        const baselineUrls = await extractGeneratedImageUrls(page);
        console.log(`[生成图片] baseline 图片数量: ${baselineUrls.length}`);

        // 7. 等待豆包生成新图片
        let generatedImages = [];
        if (waitResult) {
            console.log('[步骤1/3] 等待豆包生成图片...');
            const newUrls = await waitForGeneratedImages(page, { timeout, baselineUrls });
            if (newUrls.length > 0) {
                const sessionId = uuidv4();
                const outDir = path.join(GENERATED_DIR, sessionId);
                generatedImages = await downloadGeneratedImages(newUrls, outDir);
                console.log(`[步骤1/3] 已下载 ${generatedImages.length} 张生成图片`);
            }
        }

        // 8. 第二步：发送原图 + 小红书文案提示词，获取文案
        let copyText = null;
        let copyError = null;
        if (generateCopy) {
            try {
                console.log('[步骤2/3] 开始生成小红书笔记文案...');
                await sendToDoubaoChat(page, validPaths, COPY_PROMPT);
                copyText = await waitForGeneratedText(page, { timeout: 180000 });
                console.log(`[步骤2/3] 文案获取完成，长度: ${copyText ? copyText.length : 0}`);
                if (!copyText) {
                    copyError = '未获取到文案文本';
                }
            } catch (copyErr) {
                console.error('[步骤2/3] 文案生成失败:', copyErr.message);
                copyError = copyErr.message;
            }
        }

        // 9. 第三步：发布到小红书（可选）
        let publishResult = null;
        let publishError = null;
        if (publishXhs && generatedImages.length > 0) {
            try {
                console.log('[步骤3/3] 开始发布到小红书...');
                publishResult = await publishToXiaohongshu({ generatedImages, copyText, safeMode });
                console.log(`[步骤3/3] 小红书发布结果: ${publishResult.published ? '成功' : '未知'}`);
            } catch (publishErr) {
                console.error('[步骤3/3] 小红书发布失败:', publishErr.message);
                publishError = publishErr.message;
                publishResult = { success: false, published: false, error: publishErr.message };
            }
        }

        // 10. 归档：原图 + 提示词 + 生成图片 + 文案 + 发布时间戳
        let archive = null;
        try {
            archive = await archiveSession({
                originalPaths: validPaths,
                prompt: prompt.trim(),
                generatedImages,
                copyText,
                publishResult
            });
        } catch (archiveErr) {
            console.warn('[归档] 失败:', archiveErr.message);
        }

        const response = {
            success: true,
            message: generatedImages.length > 0
                ? `已生成 ${generatedImages.length} 张图片${copyText ? ' + 小红书文案' : ''}${publishResult ? (publishResult.published ? ' + 已发布到小红书' : ' + 小红书发布未完成') : ''}`
                : (copyText ? '已获取小红书文案' : '已发送给豆包 APP'),
            generatedImages: generatedImages.map(img => ({
                url: img.url,
                filename: img.filename,
                size: img.size,
                localUrl: `/generated/${path.relative(GENERATED_DIR, img.localPath).replace(/\\/g, '/')}`
            })),
            copyText,
            copyError,
            publishResult: publishResult ? {
                published: publishResult.published,
                needLogin: publishResult.needLogin,
                title: publishResult.title,
                body: publishResult.body,
                error: publishError
            } : null,
            publishError,
            archive: archive ? {
                id: archive.archiveId,
                timestamp: archive.metadata.timestamp,
                path: `/archive/${archive.archiveId}`,
                originalCount: archive.metadata.originalCount,
                generatedCount: archive.metadata.generatedCount,
                hasCopyText: !!archive.metadata.copyText,
                published: archive.metadata.published
            } : null
        };

        res.json(response);
    } catch (err) {
        console.error('[发送] 失败:', err.message);
        res.status(500).json({ success: false, error: err.message });
    } finally {
        // 只断开 Playwright 与豆包 APP 的连接，不关闭 APP 窗口。
    }
});

// ==================== 独立发布接口：从归档中重新发布到小红书 ====================

app.post('/api/publish-xhs', async (req, res) => {
    const { archiveId, generatedImages: providedImages, copyText: providedCopyText, safeMode = false } = req.body;

    let generatedImages = [];
    let copyText = '';

    if (archiveId) {
        // 从归档中读取
        const archiveRoot = path.join(ARCHIVE_DIR, archiveId);
        const metadataPath = path.join(archiveRoot, 'metadata.json');
        if (!fs.existsSync(metadataPath)) {
            return res.status(404).json({ success: false, error: '归档不存在' });
        }
        try {
            const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
            copyText = metadata.copyText || '';
            generatedImages = (metadata.generated || []).map(f => ({
                localPath: path.join(archiveRoot, 'generated', f.filename),
                filename: f.filename
            }));
        } catch (e) {
            return res.status(500).json({ success: false, error: '读取归档失败：' + e.message });
        }
    } else if (providedImages && providedImages.length > 0 && providedCopyText) {
        // 直接传入图片路径和文案
        generatedImages = providedImages.map(p => ({
            localPath: p,
            filename: path.basename(p)
        }));
        copyText = providedCopyText;
    } else {
        return res.status(400).json({ success: false, error: '请提供 archiveId 或 generatedImages + copyText' });
    }

    if (generatedImages.length === 0) {
        return res.status(400).json({ success: false, error: '没有可用的生成图片' });
    }

    try {
        const publishResult = await publishToXiaohongshu({ generatedImages, copyText, safeMode });
        res.json({
            success: true,
            message: publishResult.published ? '已成功发布到小红书' : '已提交发布，请在小红书窗口中确认结果',
            publishResult
        });
    } catch (err) {
        console.error('[发布小红书] 失败:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// 小红书发布页调试接口：打开页面并返回 DOM/登录态信息，可等待登录
app.post('/api/debug-xhs', async (req, res) => {
    try {
        const { waitForLogin = false, timeout = 300000 } = req.body;
        const pageInfo = await debugXiaohongshuPage({ waitForLogin, loginTimeout: timeout });
        res.json({
            success: true,
            message: pageInfo.isLoginPage
                ? (waitForLogin ? '等待登录超时或未完成登录' : '当前未登录，请在新打开的浏览器窗口中登录')
                : '已获取小红书发布页信息',
            pageInfo
        });
    } catch (err) {
        console.error('[小红书调试] 接口失败:', err.message);
        res.status(500).json({ success: false, error: err.message });
    }
});

// ==================== 豆包 APP DOM 操作 ====================

async function detectLoginStatus(page) {
    try {
        // 1. 先检查是否存在可用的聊天输入框 —— 这是已登录的最可靠标志
        const inputSelectors = [
            'textarea[placeholder*="发消息"]',
            'textarea[placeholder*="消息"]',
            '[class*="semi-input-textarea"]',
            'textarea[placeholder]',
            '[contenteditable="true"]',
            'textarea',
            '.ProseMirror',
            '[role="textbox"]'
        ];

        for (const sel of inputSelectors) {
            try {
                const el = await page.$(sel);
                if (el) {
                    const visible = await el.isVisible().catch(() => false);
                    const enabled = await el.isEnabled().catch(() => false);
                    if (visible && enabled) return 'ready';
                }
            } catch (_) {}
        }

        // 2. 没有可用输入框时，再检查明显的未登录标志
        const loginInfo = await page.evaluate(() => {
            const allText = document.body.innerText || '';
            const hasLoginText = /登录|手机号登录|扫码登录|请先登录|手机登录/.test(allText);

            const all = document.querySelectorAll('button, a, div, span');
            let loginBtn = false;
            for (const el of all) {
                const text = (el.innerText || el.getAttribute('aria-label') || '').trim();
                if (/^(登录|手机号登录|扫码登录)$/.test(text)) {
                    const rect = el.getBoundingClientRect();
                    if (rect.width > 20 && rect.height > 20) {
                        loginBtn = true;
                        break;
                    }
                }
            }

            return { hasLoginText, loginBtn };
        }).catch(() => ({ hasLoginText: false, loginBtn: false }));

        if (loginInfo.loginBtn || loginInfo.hasLoginText) {
            return 'need_login';
        }

        return 'unknown';
    } catch (_) {
        return 'unknown';
    }
}

async function clickNewChat(page) {
    // 优先通过 innerText 精确匹配，豆包的"新对话"按钮可能是 div/a/button/span
    try {
        const clicked = await page.evaluate(() => {
            const all = document.querySelectorAll('a, div, button, span, li');
            for (const el of all) {
                const text = (el.innerText || el.getAttribute('aria-label') || '').trim();
                if (text === '新对话' || text === '新会话' || text === '新建会话' || text === '新建对话') {
                    const rect = el.getBoundingClientRect();
                    if (rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.left >= 0) {
                        el.click();
                        el.focus && el.focus();
                        return true;
                    }
                }
            }
            return false;
        });
        if (clicked) {
            console.log('[发送] 点击「新对话」按钮');
            await page.waitForTimeout(800);
            return;
        }
    } catch (_) {}

    // 兜底：Playwright 常用选择器
    const selectors = [
        '[class*="sidebar_nav_item"]:has-text("新对话")',
        'a:has-text("新对话")',
        'div:has-text("新对话")',
        'button:has-text("新对话")',
        '[class*="new-conversation"]',
        '[class*="newChat"]',
        '[data-testid="new-chat-button"]',
        'div[class*="sidebar"] a',
        'div[class*="sider"] a'
    ];

    for (const sel of selectors) {
        try {
            const el = await page.$(sel);
            if (el && await el.isVisible().catch(() => false)) {
                await el.click();
                console.log('[发送] 点击新建会话按钮');
                await page.waitForTimeout(800);
                return;
            }
        } catch (_) {}
    }

    // 最后兜底：快捷键 Ctrl+Shift+O（豆包部分版本支持）
    try {
        await page.keyboard.down('Control');
        await page.keyboard.down('Shift');
        await page.keyboard.press('O');
        await page.keyboard.up('Shift');
        await page.keyboard.up('Control');
        await page.waitForTimeout(800);
        console.log('[发送] 尝试使用快捷键新建会话');
    } catch (_) {
        console.log('[发送] 未找到新建会话按钮，将在当前会话继续发送');
    }
}

async function uploadReferenceImages(page, imagePaths, inputBox) {
    if (!imagePaths || imagePaths.length === 0) return false;
    console.log(`[发送] 准备上传 ${imagePaths.length} 张参考图片...`);

    // 先聚焦输入框，确保图片能插入到当前会话
    if (inputBox) {
        await inputBox.click().catch(() => {});
        await inputBox.focus().catch(() => {});
        await page.waitForTimeout(200);
    }

    const strategies = [
        // 策略1：通过输入框左侧的 + 菜单 -> "上传文件或图片"
        async () => {
            try {
                const plusBtn = await page.$('#input-engine-container button[aria-haspopup="menu"]');
                if (!plusBtn) return false;

                const rect = await plusBtn.evaluate(el => {
                    const r = el.getBoundingClientRect();
                    return { x: r.x, y: r.y, width: r.width, height: r.height };
                });
                if (!rect || rect.width <= 0 || rect.height <= 0) return false;

                // 真实鼠标点击 + 按钮
                await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
                await page.waitForTimeout(800);

                // 等待菜单项出现
                const menuItem = await page.waitForSelector('text=上传文件或图片', { timeout: 3000 }).catch(() => null);
                if (!menuItem) {
                    console.log('[发送] 未找到"上传文件或图片"菜单项');
                    return false;
                }

                const itemRect = await menuItem.evaluate(el => {
                    const r = el.getBoundingClientRect();
                    return { x: r.x, y: r.y, width: r.width, height: r.height };
                });

                const [fileChooser] = await Promise.all([
                    page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null),
                    page.mouse.click(itemRect.x + itemRect.width / 2, itemRect.y + itemRect.height / 2)
                ]);

                if (fileChooser) {
                    await fileChooser.setFiles(imagePaths);
                    console.log(`[发送] ✅ 通过 + 菜单上传 ${imagePaths.length} 张图`);
                    return true;
                }
            } catch (err) {
                console.warn('[发送] + 菜单上传策略出错:', err.message);
            }
            return false;
        },
        // 策略2：点击隐藏文件输入框，等待 filechooser
        async () => {
            try {
                const fileInput = await page.$('input[type="file"]');
                if (!fileInput) return false;
                const [fileChooser] = await Promise.all([
                    page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null),
                    fileInput.click({ force: true })
                ]);
                if (fileChooser) {
                    await fileChooser.setFiles(imagePaths);
                    console.log(`[发送] ✅ 通过 filechooser 上传 ${imagePaths.length} 张图`);
                    return true;
                }
            } catch (_) {}
            return false;
        },
        // 策略3：直接设置隐藏文件输入框
        async () => {
            const selectors = [
                'input[type="file"][accept*="image"]',
                'input[type="file"][accept*="png"]',
                'input[type="file"][accept*="jpg"]',
                'input[type="file"]'
            ];
            for (const sel of selectors) {
                try {
                    const inputs = await page.$$(sel);
                    let fileInput = null;
                    for (const el of inputs) {
                        const accept = await el.getAttribute('accept').catch(() => '');
                        if (/image|png|jpe?g|webp/i.test(accept)) {
                            fileInput = el;
                            break;
                        }
                    }
                    if (!fileInput && inputs.length > 0) fileInput = inputs[0];
                    if (fileInput) {
                        await fileInput.click({ force: true }).catch(() => {});
                        await page.waitForTimeout(200);
                        await fileInput.setInputFiles(imagePaths);
                        await fileInput.evaluate(el => {
                            el.dispatchEvent(new Event('change', { bubbles: true }));
                            el.dispatchEvent(new Event('input', { bubbles: true }));
                        }).catch(() => {});
                        await page.waitForTimeout(500);
                        console.log(`[发送] ✅ 已设置 ${imagePaths.length} 张图到文件输入框`);
                        return true;
                    }
                } catch (_) {}
            }
            return false;
        }
    ];

    for (const strategy of strategies) {
        try {
            const ok = await strategy();
            if (ok) return true;
        } catch (err) {
            console.warn('[发送] 上传策略出错:', err.message);
        }
    }

    console.log('[发送] ⚠️ 图片上传未成功，将只发送提示词');
    return false;
}

async function waitForInputImages(page, inputBox, timeout = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        const count = await page.evaluate(() => {
            // 优先在输入框容器内查找 blob 图片或实际图片附件
            const container = document.querySelector('#input-engine-container');
            if (container) {
                const blobImgs = Array.from(container.querySelectorAll('img')).filter(img => {
                    const src = img.src || '';
                    return src.startsWith('blob:') || src.startsWith('data:image') || src.includes('upload') || src.includes('attachment');
                });
                if (blobImgs.length > 0) return blobImgs.length;
            }
            // 兜底：检查输入框本身
            const inputEl = document.querySelector('textarea[data-testid="chat_input_input"]') || document.activeElement;
            if (inputEl) {
                const allImgs = inputEl.closest('#input-engine-container')?.querySelectorAll('img') || inputEl.querySelectorAll('img');
                if (allImgs.length > 0) return allImgs.length;
            }
            return 0;
        });

        if (count > 0) {
            console.log(`[发送] ✅ 检测到输入框中有 ${count} 张图片/附件`);
            return count;
        }
        await page.waitForTimeout(500);
    }
    console.log('[发送] ⚠️ 等待输入框图片超时，继续输入提示词');
    return 0;
}

async function focusInputAfterImages(page, inputBox) {
    await inputBox.focus().catch(() => {});
    await inputBox.click().catch(() => {});

    const isTextArea = await inputBox.evaluate(el => el.tagName === 'TEXTAREA' || el.tagName === 'INPUT').catch(() => false);
    if (isTextArea) {
        await inputBox.evaluate(el => {
            el.selectionStart = el.selectionEnd = el.value.length;
        });
    } else {
        await inputBox.evaluate(el => {
            el.focus();
            const selection = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
            selection.removeAllRanges();
            selection.addRange(range);
        });
    }
}


async function findInputBox(page) {
    const selectors = [
        'textarea[placeholder*="发消息"]',
        'textarea[placeholder*="消息"]',
        '[class*="semi-input-textarea"]',
        'textarea[placeholder]',
        '[contenteditable="true"]',
        'textarea',
        '.ProseMirror',
        '[role="textbox"]',
        '[class*="editor"] [contenteditable="true"]',
        '[class*="chat-input"] textarea',
        '[class*="input-area"] textarea',
        '[class*="textarea"]'
    ];

    for (const sel of selectors) {
        try {
            const el = await page.$(sel);
            if (el) {
                const visible = await el.isVisible().catch(() => false);
                const enabled = await el.isEnabled().catch(() => false);
                if (visible && enabled) {
                    console.log(`[发送] 找到输入框: ${sel}`);
                    return el;
                }
            }
        } catch (_) {}
    }

    try {
        const handle = await page.evaluateHandle(() => {
            const textareas = Array.from(document.querySelectorAll('textarea'));
            const editables = Array.from(document.querySelectorAll('[contenteditable="true"]'));
            for (const el of [...textareas, ...editables]) {
                const rect = el.getBoundingClientRect();
                if (rect.width > 100 && rect.height > 30) return el;
            }
            return null;
        });
        if (handle) return handle.asElement();
    } catch (_) {}

    return null;
}

async function clickSendButton(page) {
    // 优先通过精确 selector 找按钮
    const selectors = [
        'button[aria-label="发送"]',
        'button[aria-label="Send"]',
        'button:has-text("发送")',
        '.send-btn',
        '[class*="send"] button:not([disabled])',
        'button[class*="send"]',
        '[data-testid="send-button"]',
        '[class*="semi-button"] [class*="send"]',
        // 豆包输入框右侧常见发送按钮
        '[class*="chat-input"] button',
        '[class*="input-area"] button',
        'form button'
    ];

    for (const sel of selectors) {
        try {
            const btns = await page.$$(sel);
            for (const btn of btns) {
                const visible = await btn.isVisible().catch(() => false);
                const enabled = await btn.isEnabled().catch(() => true);
                if (visible && enabled) {
                    await btn.click();
                    console.log('[发送] ✅ 点击发送按钮');
                    return true;
                }
            }
        } catch (_) {}
    }

    // 兜底：通过 innerText 在按钮/SVG 父级中查找
    try {
        const clicked = await page.evaluate(() => {
            const all = document.querySelectorAll('button, a, div, span, svg');
            for (const el of all) {
                const text = (el.innerText || el.getAttribute('aria-label') || '').trim();
                if (/^(发送|Send)$/.test(text)) {
                    const rect = el.getBoundingClientRect();
                    if (rect.width > 0 && rect.height > 0) {
                        el.click();
                        return true;
                    }
                }
            }
            return false;
        });
        if (clicked) {
            console.log('[发送] ✅ 通过文本匹配点击发送按钮');
            return true;
        }
    } catch (_) {}

    console.log('[发送] 未找到发送按钮，将使用 Enter 键发送');
    return false;
}

// ==================== 生成图片抓取与下载 ====================

async function extractGeneratedImageUrls(page) {
    return await page.evaluate(() => {
        const urls = new Set();
        const imgs = document.querySelectorAll('img');
        for (const img of imgs) {
            const src = img.src || '';
            const rect = img.getBoundingClientRect();
            // 过滤出豆包生成的图片：来自 imagex-sign.byteimg.com 且包含 rc_gen_image
            if (src.includes('rc_gen_image') && rect.width > 50 && rect.height > 50) {
                urls.add(src);
            }
        }
        return Array.from(urls);
    });
}

function downloadImage(url, dest, redirectCount = 0) {
    return new Promise((resolve, reject) => {
        if (redirectCount > 5) {
            reject(new Error('Too many redirects'));
            return;
        }
        const protocol = url.startsWith('https') ? https : http;
        const file = fs.createWriteStream(dest);
        protocol.get(url, (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
                file.close();
                fs.unlink(dest, () => {});
                const redirectUrl = new URL(res.headers.location, url).href;
                resolve(downloadImage(redirectUrl, dest, redirectCount + 1));
                return;
            }
            if (res.statusCode !== 200) {
                file.close();
                reject(new Error(`HTTP ${res.statusCode}`));
                return;
            }
            res.pipe(file);
            file.on('finish', () => file.close(() => resolve(dest)));
            file.on('error', reject);
        }).on('error', (err) => {
            file.close();
            reject(err);
        });
    });
}

async function extractPageImages(page) {
    return await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll('img'));
        const results = [];
        for (const img of imgs) {
            const src = (img.currentSrc || img.src || '').trim();
            if (!src || src.startsWith('data:') || src.startsWith('blob:')) continue;

            const rect = img.getBoundingClientRect();
            const nw = img.naturalWidth || rect.width || 0;
            const nh = img.naturalHeight || rect.height || 0;
            if (nw < 200 || nh < 200) continue;

            // 排除常见头像/图标/Logo/静态资源 CDN
            const lower = src.toLowerCase();
            if (/avatar|icon|logo|emoji|profile|user|head|badge|loading|skeleton|picasso-static|xhscdn\.com\/avatar/i.test(lower)) continue;

            results.push({ src, width: nw, height: nh, area: nw * nh });
        }
        return results;
    });
}

async function fetchUrlImages(targetUrl) {
    const browser = await chromium.launch({
        headless: true,
        args: [
            '--disable-blink-features=AutomationControlled',
            '--no-sandbox',
            '--disable-setuid-sandbox'
        ]
    });

    // 使用移动端 UA，可绕过小红书等站点的登录拦截
    const context = await browser.newContext({
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1',
        viewport: { width: 390, height: 844 },
        deviceScaleFactor: 3
    });

    const page = await context.newPage();

    // 隐藏自动化特征
    await page.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
        Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
    });

    try {
        console.log(`[URL抓图] 开始访问：${targetUrl}`);
        await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 45000 });

        // 先等待页面主内容渲染
        await page.waitForTimeout(3000);

        let imageInfos = await extractPageImages(page);

        // 如果内容图片太少，尝试温和滚动触发懒加载（小红书直接滚到底会切换视图，所以分小段滚动）
        if (imageInfos.filter(i => i.width >= 400 && i.height >= 400).length < 2) {
            await page.evaluate(() => {
                window.scrollBy(0, 300);
            });
            await page.waitForTimeout(1500);
            imageInfos = await extractPageImages(page);
        }

        // 去重并按面积排序
        const seen = new Set();
        const unique = [];
        for (const info of imageInfos) {
            if (seen.has(info.src)) continue;
            seen.add(info.src);
            unique.push(info);
        }
        unique.sort((a, b) => b.area - a.area);
        const topImages = unique.slice(0, 20);

        console.log(`[URL抓图] 提取到 ${topImages.length} 张候选图片`);

        // 下载图片
        const sessionId = `${Date.now()}-${uuidv4().slice(0, 8)}`;
        const sessionDir = path.join(FETCHED_DIR, sessionId);
        fs.mkdirSync(sessionDir, { recursive: true });

        const files = [];
        for (let i = 0; i < topImages.length; i++) {
            const info = topImages[i];
            try {
                const absoluteUrl = new URL(info.src, targetUrl).href;
                const urlPath = new URL(absoluteUrl).pathname;
                let ext = (path.extname(urlPath).replace(/^\./, '') || 'jpg').toLowerCase();
                if (!['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'].includes(ext)) ext = 'jpg';
                if (ext === 'jpeg') ext = 'jpg';

                const filename = `fetched_${String(i + 1).padStart(2, '0')}.${ext}`;
                const dest = path.join(sessionDir, filename);

                await downloadImage(absoluteUrl, dest);
                const stats = fs.statSync(dest);
                if (stats.size < 2048) continue; // 过滤太小的失败下载

                files.push({
                    originalName: filename,
                    path: dest,
                    url: `/fetched/${sessionId}/${filename}`,
                    sourceUrl: absoluteUrl,
                    width: info.width,
                    height: info.height,
                    size: stats.size
                });
            } catch (err) {
                console.warn('[URL抓图] 下载失败:', info.src, err.message);
            }
        }

        console.log(`[URL抓图] 成功下载 ${files.length} 张图片到 ${sessionDir}`);
        return files;
    } finally {
        await browser.close();
    }
}

async function downloadGeneratedImages(imageUrls, outDir) {
    if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
    const saved = [];
    for (let i = 0; i < imageUrls.length; i++) {
        const url = imageUrls[i];
        // 从 URL 中解析扩展名，兜底 png
        const extMatch = url.match(/rc_gen_image\/[^/]+\.([a-zA-Z0-9]+)/);
        let ext = extMatch ? extMatch[1] : 'png';
        if (ext === 'jpeg') ext = 'jpg';
        const dest = path.join(outDir, `image_${String(i + 1).padStart(2, '0')}.${ext}`);
        try {
            await downloadImage(url, dest);
            const stats = fs.statSync(dest);
            saved.push({ url, localPath: dest, filename: path.basename(dest), size: stats.size });
        } catch (err) {
            console.warn('[下载图片] 失败:', url, err.message);
        }
    }
    return saved;
}

async function waitForGeneratedImages(page, options = {}) {
    const { timeout = 120000, minCount = 1, baselineUrls = [] } = options;
    const start = Date.now();
    const baselineSet = new Set(baselineUrls);

    while (Date.now() - start < timeout) {
        const urls = await extractGeneratedImageUrls(page);
        const newUrls = urls.filter(u => !baselineSet.has(u));

        if (newUrls.length >= minCount) {
            console.log(`[生成图片] 检测到 ${newUrls.length} 张新图片`);
            return newUrls;
        }

        // 等待 1.5 秒再检查
        await page.waitForTimeout(1500);
    }

    console.log('[生成图片] 等待超时，未检测到新图片');
    return [];
}

// ==================== 归档 ====================

function formatTimestamp(date) {
    const pad = n => String(n).padStart(2, '0');
    const YYYY = date.getFullYear();
    const MM = pad(date.getMonth() + 1);
    const DD = pad(date.getDate());
    const HH = pad(date.getHours());
    const mm = pad(date.getMinutes());
    const ss = pad(date.getSeconds());
    return `${YYYY}${MM}${DD}-${HH}${mm}${ss}`;
}

async function archiveSession({ originalPaths, prompt, generatedImages, copyText, publishResult }) {
    const timestamp = new Date();
    const archiveId = `${formatTimestamp(timestamp)}-${uuidv4().slice(0, 8)}`;
    const archiveRoot = path.join(ARCHIVE_DIR, archiveId);
    const originalsDir = path.join(archiveRoot, 'originals');
    const generatedDir = path.join(archiveRoot, 'generated');

    fs.mkdirSync(originalsDir, { recursive: true });
    fs.mkdirSync(generatedDir, { recursive: true });

    const originalFiles = [];
    for (let i = 0; i < originalPaths.length; i++) {
        const src = originalPaths[i];
        if (!fs.existsSync(src)) continue;
        const ext = path.extname(src) || '.png';
        const filename = `original_${String(i + 1).padStart(2, '0')}${ext}`;
        const dest = path.join(originalsDir, filename);
        fs.copyFileSync(src, dest);
        originalFiles.push({ filename, size: fs.statSync(dest).size });
    }

    const generatedFiles = [];
    for (let i = 0; i < generatedImages.length; i++) {
        const img = generatedImages[i];
        if (!fs.existsSync(img.localPath)) continue;
        const ext = path.extname(img.localPath) || '.png';
        const filename = `generated_${String(i + 1).padStart(2, '0')}${ext}`;
        const dest = path.join(generatedDir, filename);
        fs.copyFileSync(img.localPath, dest);
        generatedFiles.push({ filename, size: fs.statSync(dest).size });
    }

    const metadata = {
        id: archiveId,
        timestamp: timestamp.toISOString(),
        timestampLocal: timestamp.toLocaleString('zh-CN'),
        prompt: prompt || '',
        copyText: copyText || '',
        originalCount: originalFiles.length,
        generatedCount: generatedFiles.length,
        published: publishResult ? { success: publishResult.success, published: publishResult.published, title: publishResult.title, body: publishResult.body } : null,
        originals: originalFiles,
        generated: generatedFiles
    };

    fs.writeFileSync(path.join(archiveRoot, 'metadata.json'), JSON.stringify(metadata, null, 2), 'utf8');
    fs.writeFileSync(path.join(archiveRoot, 'prompt.txt'), (prompt || ''), 'utf8');

    if (copyText) {
        fs.writeFileSync(path.join(archiveRoot, 'copywriting.txt'), copyText, 'utf8');
    }

    console.log(`[归档] ✅ 已归档到 archive/${archiveId}${copyText ? '（含文案）' : ''}`);
    return { archiveId, archiveRoot, metadata };
}

// ==================== 小红书自动发布 ====================

function ensureDebugDir() {
    if (!fs.existsSync(DEBUG_DIR)) fs.mkdirSync(DEBUG_DIR, { recursive: true });
}

async function debugScreenshot(page, name) {
    ensureDebugDir();
    const file = path.join(DEBUG_DIR, `${Date.now()}-${name}.png`);
    try {
        await page.screenshot({ path: file, fullPage: true });
        console.log(`[小红书调试] 截图已保存: ${file}`);
        return file;
    } catch (err) {
        console.warn(`[小红书调试] 截图失败 ${name}:`, err.message);
        return null;
    }
}

// 辅助函数：通用填写元素（先 fill，再 type，再 evaluate 兜底）
async function smartFillElement(page, selector, text) {
    const el = await page.locator(selector).first();
    if (await el.count() === 0) return false;
    if (!await el.isVisible().catch(() => false)) return false;

    const tagName = await el.evaluate(e => e.tagName.toLowerCase()).catch(() => '');

    // 方法1：fill
    try {
        await el.fill(text);
        return true;
    } catch (_) {}

    // 方法2：click + select all + type（对 contenteditable 或特殊输入框有效）
    try {
        await el.click();
        await page.keyboard.press('Control+a');
        await page.keyboard.type(text);
        return true;
    } catch (_) {}

    // 方法3：evaluate 直接设置
    try {
        await el.evaluate((node, val, tag) => {
            if (tag === 'input' || tag === 'textarea') {
                node.value = val;
            } else {
                node.innerText = val;
            }
            node.dispatchEvent(new Event('input', { bubbles: true }));
            node.dispatchEvent(new Event('change', { bubbles: true }));
        }, text, tagName);
        return true;
    } catch (_) {}

    return false;
}

async function publishToXiaohongshu({ generatedImages, copyText, safeMode = false }) {
    if (!generatedImages || generatedImages.length === 0) {
        throw new Error('没有生成图片，无法发布到小红书');
    }

    const { title, body } = parseCopyText(copyText);
    const imagePaths = generatedImages.map(img => img.localPath).filter(p => fs.existsSync(p));
    if (imagePaths.length === 0) {
        throw new Error('生成图片文件不存在');
    }

    console.log(`[小红书] 准备发布：标题 ${title.length} 字，正文 ${body.length} 字，图片 ${imagePaths.length} 张，安全模式=${safeMode}`);

    // 启动带持久化上下文的浏览器（用于保存登录态）
    let browser = null;
    try {
        browser = await chromium.launchPersistentContext(XHS_USER_DATA_DIR, {
            headless: false,
            args: [
                '--disable-blink-features=AutomationControlled',
                '--no-sandbox',
                '--disable-setuid-sandbox'
            ],
            viewport: { width: 1280, height: 800 }
        });
    } catch (err) {
        throw new Error(`启动小红书浏览器失败：${err.message}`);
    }

    const page = await browser.newPage();
    const debugScreenshots = [];
    let result = {
        success: false,
        published: false,
        needLogin: false,
        safeMode,
        title,
        body,
        imageCount: imagePaths.length,
        debugScreenshots
    };
    let keepBrowserOpen = false;

    try {
        console.log('[小红书] 打开创作者发布页面...');
        await page.goto(XHS_PUBLISH_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(2500);
        const shot1 = await debugScreenshot(page, '01-open-publish-page');
        if (shot1) debugScreenshots.push(shot1);

        // 检测是否处于登录页
        const currentUrl = page.url();
        const pageText = await page.evaluate(() => document.body.innerText || '').catch(() => '');
        const isLogin = isLoginPage(currentUrl, pageText);

        if (isLogin) {
            console.log('[小红书] 未登录，请在新打开的浏览器窗口中完成登录...');
            result.needLogin = true;

            // 等待用户登录：URL 变成发布页，或页面出现发布相关元素
            try {
                await waitForPublishPage(page, 300000);
            } catch (loginTimeout) {
                const shot = await debugScreenshot(page, '02-login-timeout');
                if (shot) debugScreenshots.push(shot);
                throw new Error('等待小红书登录超时，请在 5 分钟内完成登录');
            }
            await page.waitForTimeout(3000);
            const shot2 = await debugScreenshot(page, '02-after-login');
            if (shot2) debugScreenshots.push(shot2);
            console.log('[小红书] 登录完成，继续发布...');
        }

        // 等待发布页表单加载完成
        await waitForXhsFormReady(page, 30000);
        await page.waitForTimeout(1000);

        // 动态探测发布页表单元素
        console.log('[小红书] 正在探测发布页表单元素...');
        const fields = await findXhsFormFields(page);
        console.log('[小红书] 探测结果:', JSON.stringify(fields, null, 2));

        // 选择「上传图文」标签（小红书 Tab 组件有可见 tab 和隐藏 accessibility 副本，
        // 普通文本选择器会命中隐藏副本导致点击无效，因此统一使用坐标点击的 clickXhsImageTab）
        const clicked = await clickXhsImageTab(page);
        if (clicked) {
            await waitForXhsFormReady(page, 30000);
            await page.waitForTimeout(1000);
            const fields2 = await findXhsFormFields(page);
            console.log('[小红书] 切换标签后探测结果:', JSON.stringify(fields2, null, 2));
            if (fields2.titleSelector) fields.titleSelector = fields2.titleSelector;
            if (fields2.bodySelector) fields.bodySelector = fields2.bodySelector;
            if (fields2.fileInputSelector) fields.fileInputSelector = fields2.fileInputSelector;
            if (fields2.publishBtnSelector) fields.publishBtnSelector = fields2.publishBtnSelector;
        }

        // 上传图片：查找文件输入框
        console.log('[小红书] 正在上传图片...');
        let uploaded = false;
        let uploadError = null;

        // 优先找 accept 包含 image 的文件输入框
        const fileInputs = await page.$$('input[type="file"]');
        console.log(`[小红书] 发现 ${fileInputs.length} 个文件输入框`);

        // 按 accept 属性排序，优先 image
        const sortedInputs = [];
        for (const input of fileInputs) {
            const accept = await input.getAttribute('accept').catch(() => '');
            if (/image|jpg|jpeg|png|webp/i.test(accept)) {
                sortedInputs.unshift(input);
            } else {
                sortedInputs.push(input);
            }
        }

        for (const input of sortedInputs) {
            try {
                await input.setInputFiles(imagePaths);
                uploaded = true;
                console.log(`[小红书] ✅ 已通过文件输入框上传 ${imagePaths.length} 张图`);
                break;
            } catch (err) {
                uploadError = err.message;
                console.warn('[小红书] 某个文件输入框上传失败:', err.message);
            }
        }

        // 兜底：尝试点击上传区域触发文件选择器
        if (!uploaded) {
            try {
                const uploadAreaSelectors = [
                    '[class*="upload"]',
                    '[class*="Upload"]',
                    '.publish-upload',
                    '.upload-wrapper',
                    '.note-upload',
                    '[class*="publish"] [class*="upload"]',
                    'div:has-text("上传图文")',
                    'div:has-text("上传图片")',
                    'div:has-text("点击上传")',
                    'div:has-text("拖拽到此处")',
                    'div:has-text("选择图片")',
                    'div:has-text("添加图片")',
                    'div:has-text("上传封面")',
                    'span:has-text("上传图文")',
                    'span:has-text("点击上传")'
                ];
                for (const sel of uploadAreaSelectors) {
                    try {
                        const area = await page.locator(sel).first();
                        if (await area.count() > 0 && await area.isVisible().catch(() => false)) {
                            const [fileChooser] = await Promise.all([
                                page.waitForEvent('filechooser', { timeout: 5000 }).catch(() => null),
                                area.click({ timeout: 3000 }).catch(() => {})
                            ]);
                            if (fileChooser) {
                                await fileChooser.setFiles(imagePaths);
                                uploaded = true;
                                console.log(`[小红书] ✅ 通过点击上传区域上传 ${imagePaths.length} 张图`);
                                break;
                            }
                        }
                    } catch (_) {}
                }
            } catch (err) {
                console.warn('[小红书] 点击上传区域失败:', err.message);
            }
        }

        if (!uploaded) {
            const shot = await debugScreenshot(page, '03-upload-fail');
            if (shot) debugScreenshots.push(shot);
            throw new Error(`未找到小红书的图片上传入口，请检查页面结构。最后错误：${uploadError || '无'}`);
        }

        // 等待图片上传完成（出现缩略图/预览区域 或 "重新上传" 文案）
        try {
            await page.waitForFunction(
                () => {
                    const text = document.body.innerText || '';
                    return text.includes('重新上传') ||
                        text.includes('图片上传成功') ||
                        document.querySelectorAll('.img-preview, .image-preview, .upload-preview, .note-image, .cover-img, [class*="image"] [class*="preview"]').length > 0 ||
                        document.querySelectorAll('img').length > 5;
                },
                { timeout: 60000, polling: 500 }
            );
            console.log('[小红书] ✅ 检测到图片已上传');
        } catch (uploadTimeout) {
            console.warn('[小红书] 等待图片上传结果超时，但仍继续...');
        }
        await page.waitForTimeout(1500);
        const shot3 = await debugScreenshot(page, '03-after-upload');
        if (shot3) debugScreenshots.push(shot3);

        // 填写标题
        console.log('[小红书] 正在填写标题...');
        let titleFilled = false;
        if (fields.titleSelector) {
            try {
                titleFilled = await fillElement(page, page.locator(fields.titleSelector), title);
                if (titleFilled) console.log('[小红书] 标题已填写（动态探测）');
            } catch (_) {}
        }
        if (!titleFilled) {
            const titleSelectors = [
                '#title-textarea',
                'textarea[placeholder*="标题"]',
                'input[placeholder*="标题"]',
                'input[placeholder*="赞"]',
                'textarea[placeholder*="赞"]',
                'input[placeholder*="添加标题"]',
                'textarea[placeholder*="添加标题"]',
                'textarea[maxlength="20"]',
                'input[maxlength="20"]',
                '[class*="title"] textarea',
                '[class*="title"] input',
                '[class*="publish-title"]',
                '[data-testid*="title"]',
                '.editor-title',
                '.post-title',
                '.publish-title textarea'
            ];
            for (const sel of titleSelectors) {
                try {
                    const el = await page.locator(sel).first();
                    if (await el.count() > 0 && await el.isVisible().catch(() => false)) {
                        await fillElement(page, el, title);
                        titleFilled = true;
                        console.log(`[小红书] 标题已填写（选择器：${sel}）`);
                        break;
                    }
                } catch (_) {}
            }
        }
        if (!titleFilled) {
            console.warn('[小红书] 未找到标题输入框');
        }

        await page.waitForTimeout(500);

        // 填写正文
        console.log('[小红书] 正在填写正文...');
        let bodyFilled = false;
        if (fields.bodySelector) {
            try {
                bodyFilled = await fillElement(page, page.locator(fields.bodySelector), body);
                if (bodyFilled) console.log('[小红书] 正文已填写（动态探测）');
            } catch (_) {}
        }
        if (!bodyFilled) {
            const bodySelectors = [
                '#post-textarea',
                'textarea[placeholder*="正文"]',
                'textarea[placeholder*="描述"]',
                'textarea[placeholder*="添加正文"]',
                'textarea[placeholder*="添加描述"]',
                'textarea[placeholder*="说点什么"]',
                'textarea[placeholder*="分享"]',
                'div[placeholder*="正文"]',
                'div[placeholder*="添加正文"]',
                'div[placeholder*="说点什么"]',
                '[class*="content"] textarea',
                '[class*="editor"] textarea',
                '[class*="post-textarea"]',
                '[class*="publish-content"]',
                '.ql-editor',
                '.editor-content',
                '[contenteditable="true"]'
            ];
            for (const sel of bodySelectors) {
                try {
                    const el = await page.locator(sel).first();
                    if (await el.count() > 0 && await el.isVisible().catch(() => false)) {
                        await fillElement(page, el, body);
                        bodyFilled = true;
                        console.log(`[小红书] 正文已填写（选择器：${sel}）`);
                        break;
                    }
                } catch (_) {}
            }
        }
        if (!bodyFilled) {
            console.warn('[小红书] 未找到正文输入框');
        }

        await page.waitForTimeout(1000);
        const shot4 = await debugScreenshot(page, '04-after-fill');
        if (shot4) debugScreenshots.push(shot4);

        // 安全模式：只填写表单，不点击发布，并保持浏览器窗口打开供用户手动检查
        if (safeMode) {
            console.log('[小红书] 安全模式：表单已填写完成，不自动点击发布，请在小红书窗口中检查并手动发布');
            result.success = true;
            result.published = false;
            result.message = '安全模式：已填写标题、正文并上传图片，请在小红书窗口中手动检查并点击发布';
            keepBrowserOpen = true;
            // 10 分钟后自动关闭浏览器，避免进程一直残留
            setTimeout(() => {
                try { browser.close(); } catch (_) {}
            }, 10 * 60 * 1000);
            return result;
        }

        // 点击发布按钮
        console.log('[小红书] 正在点击发布按钮...');
        let publishClicked = false;

        // 策略1：优先使用动态探测到的发布按钮
        if (fields.publishBtnSelector) {
            try {
                const btn = await page.locator(fields.publishBtnSelector).first();
                if (await btn.count() > 0 && await btn.isVisible().catch(() => false) && await btn.isEnabled().catch(() => false)) {
                    await btn.click({ timeout: 3000 });
                    publishClicked = true;
                    console.log('[小红书] 已点击发布按钮（动态探测）');
                }
            } catch (_) {}
        }

        // 策略2：Playwright locator 精确点击可见按钮
        if (!publishClicked) {
            const publishBtnSelectors = [
                'button:has-text("发布")',
                'button:has-text("立即发布")',
                'button:has-text("确认发布")',
                '[class*="publish-btn"]',
                '[class*="publishButton"]',
                '[class*="submit-btn"]',
                '[class*="PublishButton"]',
                '[data-testid*="publish"]',
                '.publish-btn',
                '.submit-btn'
            ];
            for (const sel of publishBtnSelectors) {
                try {
                    const btn = await page.locator(sel).first();
                    if (await btn.count() > 0 && await btn.isVisible().catch(() => false) && await btn.isEnabled().catch(() => false)) {
                        await btn.click({ timeout: 3000 });
                        publishClicked = true;
                        console.log(`[小红书] 已点击发布按钮（选择器：${sel}）`);
                        break;
                    }
                } catch (_) {}
            }
        }

        // 策略3：通过 evaluate 兜底
        if (!publishClicked) {
            publishClicked = await page.evaluate(() => {
                const selectors = [
                    'button:has-text("发布")',
                    'button:has-text("立即发布")',
                    'button:has-text("确认发布")',
                    '[class*="publish-btn"]',
                    '[class*="publishButton"]',
                    '[class*="submit-btn"]',
                    '[class*="PublishButton"]'
                ];
                for (const sel of selectors) {
                    const el = document.querySelector(sel);
                    if (el) {
                        el.click();
                        return true;
                    }
                }
                // 兜底：遍历所有按钮找包含"发布"且不是禁用的
                const buttons = document.querySelectorAll('button');
                for (const btn of buttons) {
                    const text = (btn.innerText || '').trim();
                    if (text === '发布' || text.includes('立即发布') || text.includes('确认发布')) {
                        if (!btn.disabled) {
                            btn.click();
                            return true;
                        }
                    }
                }
                return false;
            });
        }

        if (!publishClicked) {
            const shot = await debugScreenshot(page, '05-publish-btn-not-found');
            if (shot) debugScreenshots.push(shot);
            throw new Error('未找到小红书的发布按钮');
        }

        // 等待发布结果
        await page.waitForTimeout(5000);

        const resultText = await page.evaluate(() => document.body.innerText || '').catch(() => '');
        result.published = /发布成功|已发布|审核中|笔记审核|发布中/.test(resultText);
        result.success = true;

        const shot5 = await debugScreenshot(page, '05-after-publish');
        if (shot5) debugScreenshots.push(shot5);

        console.log(`[小红书] 发布结果：${result.published ? '成功/已提交' : '已点击发布，结果未知'}`);

        // 停留几秒，让用户看到结果
        await page.waitForTimeout(3000);

    } catch (err) {
        console.error('[小红书] 发布失败:', err.message);
        const shot = await debugScreenshot(page, '99-error');
        if (shot) debugScreenshots.push(shot);
        result.success = false;
        result.error = err.message;
        // 不直接 throw，把错误带回调用方，便于前端展示调试截图
        return result;
    } finally {
        if (!keepBrowserOpen) {
            try {
                await browser.close();
            } catch (_) {}
        }
    }

    return result;
}

// 仅打开小红书发布页并截图，用于调试页面结构和登录态
async function debugXiaohongshuPage(options = {}) {
    const { waitForLogin = false, loginTimeout = 300000 } = options;
    let browser = null;
    const debugScreenshots = [];
    const pageInfo = {
        url: '',
        title: '',
        isLoginPage: false,
        hasTitleInput: false,
        hasBodyInput: false,
        hasFileInput: false,
        hasPublishButton: false,
        fileInputCount: 0,
        bodyTextSample: '',
        debugScreenshots
    };

    try {
        browser = await chromium.launchPersistentContext(XHS_USER_DATA_DIR, {
            headless: false,
            args: [
                '--disable-blink-features=AutomationControlled',
                '--no-sandbox',
                '--disable-setuid-sandbox'
            ],
            viewport: { width: 1280, height: 800 }
        });
    } catch (err) {
        throw new Error(`启动小红书浏览器失败：${err.message}`);
    }

    const page = await browser.newPage();

    try {
        console.log('[小红书调试] 打开创作者发布页面...');
        await page.goto(XHS_PUBLISH_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(3000);

        const shot = await debugScreenshot(page, 'debug-open-publish-page');
        if (shot) debugScreenshots.push(shot);

        const currentUrl = page.url();
        const pageText = await page.evaluate(() => document.body.innerText || '').catch(() => '');

        pageInfo.url = currentUrl;
        pageInfo.title = await page.title().catch(() => '');
        pageInfo.isLoginPage = isLoginPage(currentUrl, pageText);
        pageInfo.bodyTextSample = pageText.substring(0, 500);

        // 如果是登录页且要求等待登录，则等待用户登录
        if (pageInfo.isLoginPage && waitForLogin) {
            console.log('[小红书调试] 当前未登录，等待用户登录...');
            try {
                await waitForPublishPage(page, loginTimeout);
                pageInfo.isLoginPage = false;
                pageInfo.url = page.url();
                pageInfo.bodyTextSample = (await page.evaluate(() => document.body.innerText || '').catch(() => '')).substring(0, 500);
                const afterLoginShot = await debugScreenshot(page, 'debug-after-login');
                if (afterLoginShot) debugScreenshots.push(afterLoginShot);
                console.log('[小红书调试] 登录完成，已到达发布页');
            } catch (loginTimeoutErr) {
                console.warn('[小红书调试] 等待登录超时');
                pageInfo.loginTimeout = true;
            }
        }

        // 等待表单加载并切换到「上传图文」标签
        if (!pageInfo.isLoginPage) {
            await waitForXhsFormReady(page, 30000).catch(() => false);
            const clicked = await clickXhsImageTab(page);
            if (clicked) {
                await waitForXhsFormReady(page, 30000).catch(() => false);
                console.log('[小红书调试] 已切换到上传图文标签');
            }
        }

        // 统计关键元素
        pageInfo.fileInputCount = await page.$$eval('input[type="file"]', inputs => inputs.length);
        pageInfo.hasFileInput = pageInfo.fileInputCount > 0;
        pageInfo.hasTitleInput = await hasTitleInput(page);
        pageInfo.hasBodyInput = await hasBodyInput(page);
        pageInfo.hasPublishButton = await hasPublishButton(page);

        // 收集按钮文本，帮助确认发布按钮
        const buttonTexts = await page.evaluate(() => {
            return Array.from(document.querySelectorAll('button'))
                .map(b => (b.innerText || '').trim())
                .filter(t => t.length > 0 && t.length < 50)
                .slice(0, 30);
        });
        pageInfo.buttonTexts = buttonTexts;

        console.log('[小红书调试] 页面信息:', JSON.stringify(pageInfo, null, 2));

    } catch (err) {
        console.error('[小红书调试] 失败:', err.message);
        const shot = await debugScreenshot(page, 'debug-error');
        if (shot) debugScreenshots.push(shot);
        pageInfo.error = err.message;
    } finally {
        try {
            await browser.close();
        } catch (_) {}
    }

    return pageInfo;
}

// 辅助函数：判断当前是否为登录页
function isLoginPage(url, pageText) {
    return url.includes('login') ||
        /扫码登录|手机号登录|短信登录|小红书登录|登录小红书|短信验证码|发送验证码/.test(pageText);
}

// 辅助函数：等待页面从登录页跳转到发布页
async function waitForPublishPage(page, timeout = 300000) {
    await page.waitForFunction(
        () => {
            const url = window.location.href;
            const text = document.body.innerText || '';
            return url.includes('publish') && (
                text.includes('上传图文') ||
                text.includes('上传视频') ||
                text.includes('发布笔记') ||
                text.includes('添加标题') ||
                text.includes('填写标题') ||
                text.includes('上传图文') ||
                document.querySelector('input[placeholder*="标题"], textarea[placeholder*="标题"]') !== null ||
                document.querySelector('input[maxlength="20"], textarea[maxlength="20"]') !== null
            );
        },
        { timeout, polling: 1000 }
    );
}

// 辅助函数：检测是否有标题输入框
async function hasTitleInput(page) {
    const selectors = [
        'input[placeholder*="标题"]',
        'textarea[placeholder*="标题"]',
        'input[maxlength="20"]',
        'textarea[maxlength="20"]',
        '[class*="title"] input',
        '[class*="title"] textarea',
        '[class*="publish-title"]',
        '#title-textarea'
    ];
    for (const sel of selectors) {
        try {
            const el = await page.locator(sel).first();
            if (await el.count() > 0 && await el.isVisible().catch(() => false)) return true;
        } catch (_) {}
    }
    return false;
}

// 辅助函数：检测是否有正文输入框
async function hasBodyInput(page) {
    const selectors = [
        'textarea[placeholder*="正文"]',
        'textarea[placeholder*="描述"]',
        'div[placeholder*="正文"]',
        'div[placeholder*="添加正文"]',
        '[contenteditable="true"]',
        '.ql-editor',
        '.editor-content',
        '[class*="content"] textarea',
        '[class*="editor"] textarea',
        '#post-textarea'
    ];
    for (const sel of selectors) {
        try {
            const el = await page.locator(sel).first();
            if (await el.count() > 0 && await el.isVisible().catch(() => false)) return true;
        } catch (_) {}
    }
    return false;
}

// 辅助函数：检测是否有发布按钮
async function hasPublishButton(page) {
    const selectors = [
        'button:has-text("发布")',
        'button:has-text("立即发布")',
        'button:has-text("确认发布")',
        '[class*="publish-btn"]',
        '[class*="publishButton"]',
        '[class*="submit-btn"]',
        '[class*="PublishButton"]'
    ];
    for (const sel of selectors) {
        try {
            const el = await page.locator(sel).first();
            if (await el.count() > 0 && await el.isVisible().catch(() => false)) return true;
        } catch (_) {}
    }
    // 兜底：遍历按钮文本
    return await page.evaluate(() => {
        const buttons = document.querySelectorAll('button');
        for (const btn of buttons) {
            const text = (btn.innerText || '').trim();
            if (text === '发布' || text.includes('立即发布') || text.includes('确认发布')) return true;
        }
        return false;
    });
}

// 辅助函数：动态探测小红书发布页表单元素（标题、正文、上传、发布按钮）
async function findXhsFormFields(page) {
    return await page.evaluate(() => {
        const results = {
            titleSelector: null,
            bodySelector: null,
            fileInputSelector: null,
            publishBtnSelector: null
        };

        // 1. 文件上传输入框：优先 accept 包含图片
        const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
        const imgInput = fileInputs.find(i => {
            const accept = (i.getAttribute('accept') || '').toLowerCase();
            return /image|jpg|jpeg|png|webp/.test(accept);
        }) || fileInputs[0];
        if (imgInput) {
            const marker = 'xhs-auto-file-' + Date.now();
            imgInput.setAttribute('data-xhs-auto', marker);
            results.fileInputSelector = `input[data-xhs-auto="${marker}"]`;
        }

        // 2. 收集所有可输入元素
        const candidates = [];
        document.querySelectorAll('input, textarea, [contenteditable="true"]').forEach(el => {
            const rect = el.getBoundingClientRect();
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden' || rect.width < 20 || rect.height < 20) return;
            const ph = (el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').toLowerCase();
            const editableText = el.innerText ? el.innerText.substring(0, 30).toLowerCase() : '';
            candidates.push({
                el,
                tag: el.tagName.toLowerCase(),
                ph,
                editableText,
                width: rect.width,
                height: rect.height,
                area: rect.width * rect.height,
                maxLength: el.getAttribute('maxlength') || ''
            });
        });

        // 3. 标题：maxLength=20 或 placeholder 包含标题/填写标题
        const titleCand = candidates.find(c => c.maxLength === '20' && c.area > 2000) ||
            candidates.find(c => /标题|填写标题|添加标题|titel/.test(c.ph) && c.area > 2000);
        if (titleCand) {
            const marker = 'xhs-auto-title-' + Date.now();
            titleCand.el.setAttribute('data-xhs-auto', marker);
            results.titleSelector = `[data-xhs-auto="${marker}"]`;
        }

        // 4. 正文：面积最大且满足 placeholder 包含正文/描述/说点什么，或是 contenteditable
        const bodyCands = candidates.filter(c =>
            c.area > 5000 &&
            (/正文|描述|内容|说点什么|添加正文|填写正文|笔记正文|正文内容/.test(c.ph) || c.tag === 'div')
        );
        bodyCands.sort((a, b) => b.area - a.area);
        if (bodyCands.length > 0) {
            const marker = 'xhs-auto-body-' + Date.now();
            bodyCands[0].el.setAttribute('data-xhs-auto', marker);
            results.bodySelector = `[data-xhs-auto="${marker}"]`;
        }

        // 5. 发布按钮：优先 class 包含 publish，或文本为发布/立即发布/确认发布
        const buttons = Array.from(document.querySelectorAll('button'));
        const publishBtn = buttons.find(b => {
            const cls = (b.className || '').toLowerCase();
            const text = (b.innerText || '').trim();
            return /publish|submit/.test(cls) && /发布|立即发布|确认发布/.test(text);
        }) || buttons.find(b => {
            const text = (b.innerText || '').trim();
            return text === '发布' || text === '立即发布' || text === '确认发布';
        }) || buttons.find(b => /发布/.test((b.innerText || '').trim()));
        if (publishBtn) {
            const marker = 'xhs-auto-publish-' + Date.now();
            publishBtn.setAttribute('data-xhs-auto', marker);
            results.publishBtnSelector = `button[data-xhs-auto="${marker}"]`;
        }

        return results;
    });
}

// 辅助函数：通用填写元素（支持 textarea/input 和 contenteditable）
async function fillElement(page, locator, text) {
    try {
        if (await locator.count() === 0) return false;
        const visible = await locator.isVisible().catch(() => false);
        if (!visible) return false;

        const tagName = await locator.evaluate(e => e.tagName.toLowerCase()).catch(() => '');
        const contenteditable = await locator.evaluate(e => e.contentEditable).catch(() => 'inherit');

        // 对普通 input/textarea 使用 fill
        if (tagName === 'input' || tagName === 'textarea') {
            try {
                await locator.fill(text);
                return true;
            } catch (_) {}
        }

        // 对 contenteditable 或 fill 失败的输入框：click + 全选 + 键盘输入
        try {
            await locator.click();
            await page.keyboard.press('Control+a');
            await page.keyboard.type(text, { delay: 5 });
            return true;
        } catch (_) {}

        // 兜底：evaluate 直接设置
        await locator.evaluate((node, val, tag, editable) => {
            if (tag === 'input' || tag === 'textarea') {
                node.value = val;
            } else if (editable === 'true' || editable === 'plaintext-only') {
                node.innerText = val;
            } else {
                node.innerText = val;
            }
            node.dispatchEvent(new Event('focus', { bubbles: true }));
            node.dispatchEvent(new Event('input', { bubbles: true }));
            node.dispatchEvent(new Event('change', { bubbles: true }));
            node.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true }));
            node.dispatchEvent(new KeyboardEvent('keyup', { key: 'a', ctrlKey: true, bubbles: true }));
        }, text, tagName, contenteditable);
        return true;
    } catch (err) {
        console.warn('[小红书] 填写元素失败:', err.message);
        return false;
    }
}

// 辅助函数：等待小红书发布页表单元素加载完成
async function waitForXhsFormReady(page, timeout = 30000) {
    try {
        await page.waitForFunction(
            () => {
                const fileInputs = document.querySelectorAll('input[type="file"]');
                const hasImgInput = Array.from(fileInputs).some(i => /image|jpg|jpeg|png|webp/i.test((i.getAttribute('accept') || '').toLowerCase()));
                const hasTitle = document.querySelector('input[maxlength="20"], textarea[maxlength="20"], input[placeholder*="标题"], textarea[placeholder*="标题"]') !== null;
                const hasBody = document.querySelector('[contenteditable="true"], textarea[placeholder*="正文"], textarea[placeholder*="描述"], div[placeholder*="正文"]') !== null;
                return hasImgInput || (hasTitle && hasBody);
            },
            { timeout, polling: 500 }
        );
        console.log('[小红书] 发布页表单已就绪');
        return true;
    } catch (e) {
        console.warn('[小红书] 等待表单就绪超时:', e.message);
        return false;
    }
}

// 辅助函数：点击小红书发布页的「上传图文」Tab
async function clickXhsImageTab(page) {
    try {
        // 小红书的 Tab 组件会同时渲染一个「可见」tab 和一个隐藏的 accessibility 副本（left:-9999px）。
        // 之前用文本选择器一直命中隐藏副本，导致点击无效。这里直接在页面中过滤出可见的 tab，
        // 用其中心坐标进行真实鼠标点击。
        const rect = await page.evaluate(() => {
            const all = document.querySelectorAll('.creator-tab, .creator-tab *');
            let target = null;
            for (const el of all) {
                if ((el.innerText || '').trim() === '上传图文') {
                    const r = el.getBoundingClientRect();
                    const style = window.getComputedStyle(el);
                    if (r.width > 0 && r.height > 0 && r.left > 0 && r.top > 0 &&
                        style.display !== 'none' && style.visibility !== 'hidden' &&
                        parseFloat(style.opacity) > 0.1) {
                        target = el;
                        break;
                    }
                }
            }
            if (!target) return null;
            const r = target.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });

        if (!rect) {
            console.warn('[小红书] 未找到可见的「上传图文」tab');
            return false;
        }

        await page.mouse.click(rect.x, rect.y);
        console.log(`[小红书] ✅ 已点击「上传图文」tab 坐标 (${Math.round(rect.x)}, ${Math.round(rect.y)})`);
        await page.waitForTimeout(1200);
        return true;
    } catch (e) {
        console.warn('[小红书] 点击「上传图文」标签失败:', e.message);
        return false;
    }
}
app.post('/api/login-xhs', async (req, res) => {
    const { timeout = 600000 } = req.body;
    let browser = null;
    const debugScreenshots = [];

    try {
        browser = await chromium.launchPersistentContext(XHS_USER_DATA_DIR, {
            headless: false,
            args: [
                '--disable-blink-features=AutomationControlled',
                '--no-sandbox',
                '--disable-setuid-sandbox'
            ],
            viewport: { width: 1280, height: 800 }
        });
    } catch (err) {
        return res.status(500).json({ success: false, error: `启动浏览器失败：${err.message}` });
    }

    const page = await browser.newPage();

    try {
        await page.goto(XHS_PUBLISH_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(3000);

        const currentUrl = page.url();
        const pageText = await page.evaluate(() => document.body.innerText || '').catch(() => '');
        const isLogin = isLoginPage(currentUrl, pageText);

        if (!isLogin) {
            const shot = await debugScreenshot(page, 'login-already');
            if (shot) debugScreenshots.push(shot);
            await browser.close();
            return res.json({
                success: true,
                message: '当前已是登录状态，可直接发布',
                isLoginPage: false,
                debugScreenshots
            });
        }

        const shot = await debugScreenshot(page, 'login-waiting');
        if (shot) debugScreenshots.push(shot);

        console.log('[小红书登录] 等待用户在新打开的浏览器窗口中完成登录...');
        try {
            await waitForPublishPage(page, timeout);
        } catch (loginTimeoutErr) {
            await browser.close();
            return res.status(400).json({
                success: false,
                error: '等待登录超时，请重新调用本接口完成登录',
                debugScreenshots
            });
        }

        await page.waitForTimeout(3000);
        const afterLoginShot = await debugScreenshot(page, 'login-success');
        if (afterLoginShot) debugScreenshots.push(afterLoginShot);

        console.log('[小红书登录] 登录完成，会话已持久化');

        // 返回发布页 DOM 探测结果
        const result = {
            success: true,
            message: '登录成功，会话已保存，后续发布流程可直接使用',
            isLoginPage: false,
            url: page.url(),
            hasTitleInput: await hasTitleInput(page),
            hasBodyInput: await hasBodyInput(page),
            hasFileInput: (await page.$$('input[type="file"]')).length > 0,
            hasPublishButton: await hasPublishButton(page),
            debugScreenshots
        };

        await browser.close();
        return res.json(result);
    } catch (err) {
        console.error('[小红书登录] 失败:', err.message);
        const shot = await debugScreenshot(page, 'login-error');
        if (shot) debugScreenshots.push(shot);
        await browser.close();
        return res.status(500).json({ success: false, error: err.message, debugScreenshots });
    }
});

function loadArchiveList() {
    try {
        const entries = fs.readdirSync(ARCHIVE_DIR, { withFileTypes: true });
        const archives = [];
        for (const entry of entries) {
            if (!entry.isDirectory()) continue;
            const metadataPath = path.join(ARCHIVE_DIR, entry.name, 'metadata.json');
            if (!fs.existsSync(metadataPath)) continue;
            try {
                const meta = JSON.parse(fs.readFileSync(metadataPath, 'utf8'));
                archives.push(meta);
            } catch (e) {
                console.warn('[归档] 读取 metadata.json 失败:', entry.name, e.message);
            }
        }
        return archives.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    } catch (e) {
        console.warn('[归档] 读取归档列表失败:', e.message);
        return [];
    }
}


// 启动服务器
app.listen(PORT, () => {
    console.log(`
╔════════════════════════════════════════════╗
║   🐰 豆包AI发送工具 - Longlongtu           ║
║   http://localhost:${PORT}                      ║
╚════════════════════════════════════════════╝
`);
});
