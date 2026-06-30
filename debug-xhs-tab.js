const { chromium } = require('playwright');
const path = require('path');

const XHS_USER_DATA_DIR = path.join(__dirname, 'xhs-browser-data');
const XHS_PUBLISH_URL = 'https://creator.xiaohongshu.com/publish/publish';

(async () => {
    const browser = await chromium.launchPersistentContext(XHS_USER_DATA_DIR, {
        headless: false,
        args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--disable-setuid-sandbox'],
        viewport: { width: 1280, height: 800 }
    });

    const page = await browser.newPage();
    await page.goto(XHS_PUBLISH_URL, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(3000);

    console.log('URL:', page.url());

    // Click the visible "上传图文" tab
    const tabRect = await page.evaluate(() => {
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

    if (tabRect) {
        console.log('Clicking visible tab at', tabRect);
        await page.mouse.click(tabRect.x, tabRect.y);
        await page.waitForTimeout(2000);
    }

    // Use the hidden file input to upload a test image
    const fileInput = await page.$('input.upload-input[type="file"]');
    if (fileInput) {
        const testImage = 'C:/Users/PC/WorkBuddy/2026-06-29-08-32-41/doubao-generator/generated/dbe1b29c-349f-4010-8cff-390327426661/image_01.png';
        await fileInput.setInputFiles([testImage]);
        console.log('Set files on hidden input');
        await page.waitForTimeout(4000);
    }

    await page.screenshot({ path: 'debug/03-after-upload.png', fullPage: true });

    // Scroll down
    await page.evaluate(() => window.scrollBy(0, 600));
    await page.waitForTimeout(1000);
    await page.screenshot({ path: 'debug/04-after-scroll.png', fullPage: true });

    // Find all elements that might be publish buttons
    const publishCandidates = await page.evaluate(() => {
        const results = [];
        const all = document.querySelectorAll('*');
        for (const el of all) {
            const text = (el.innerText || '').trim();
            if (/发布|立即发布|确认发布/.test(text)) {
                const rect = el.getBoundingClientRect();
                const style = window.getComputedStyle(el);
                if (rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden') {
                    results.push({
                        tag: el.tagName,
                        class: typeof el.className === 'string' ? el.className.substring(0, 100) : '',
                        text: text.substring(0, 100),
                        rect,
                        outerHTML: el.outerHTML.substring(0, 300)
                    });
                }
            }
        }
        return results;
    });

    console.log('Publish candidates:', JSON.stringify(publishCandidates, null, 2));

    // Find title and body inputs
    const formFields = await page.evaluate(() => {
        const titleEl = document.querySelector('input[type="text"][placeholder*="标题"]') ||
                        document.querySelector('input[placeholder*="赞"]');
        const bodyEl = document.querySelector('div[contenteditable="true"].ProseMirror') ||
                       document.querySelector('div[contenteditable="true"]');
        return {
            title: titleEl ? {
                tag: titleEl.tagName,
                class: titleEl.className,
                placeholder: titleEl.getAttribute('placeholder'),
                rect: titleEl.getBoundingClientRect(),
                outerHTML: titleEl.outerHTML.substring(0, 200)
            } : null,
            body: bodyEl ? {
                tag: bodyEl.tagName,
                class: bodyEl.className,
                placeholder: bodyEl.getAttribute('data-placeholder') || bodyEl.getAttribute('placeholder'),
                rect: bodyEl.getBoundingClientRect(),
                outerHTML: bodyEl.outerHTML.substring(0, 200)
            } : null
        };
    });

    console.log('Form fields:', JSON.stringify(formFields, null, 2));

    await browser.close();
    console.log('Done.');
})();
