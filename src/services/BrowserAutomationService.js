// src/services/BrowserAutomationService.js
// Tier 2 DOM-first Playwright browser automation in an isolated window (never hijacks user mouse).

class BrowserAutomationService {
    constructor({ headless = false } = {}) {
        this.headless = headless;
        this.browser = null;
        this.page = null;
    }

    async _ensurePage() {
        if (this.page && !this.page.isClosed()) return this.page;

        let playwright;
        try {
            playwright = require('playwright');
        } catch {
            throw new Error('Playwright is not installed. Run: npm install playwright');
        }

        try {
            this.browser = await playwright.chromium.launch({ headless: this.headless });
            const context = await this.browser.newContext();
            this.page = await context.newPage();
            return this.page;
        } catch (err) {
            throw new Error(
                `Failed to launch Playwright Chromium (${err.message}). If browsers are missing, run: npx playwright install chromium`
            );
        }
    }

    async run(params = {}) {
        const action = String(params.action || '').toLowerCase();

        if (action === 'close') {
            await this.close();
            return 'Browser closed.';
        }

        const page = await this._ensurePage();

        if (action === 'navigate') {
            let url = String(params.url || '').trim();
            if (!url) throw new Error('Missing url for browser navigate.');
            if (!/^https?:\/\//i.test(url)) url = `https://${url}`;
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
            const title = await page.title();
            return `Navigated to ${page.url()} (${title})`;
        }

        if (action === 'search_google') {
            const q = String(params.text || params.url || '').trim();
            if (!q) throw new Error('Missing search text for search_google.');
            await page.goto(`https://www.google.com/search?q=${encodeURIComponent(q)}`, {
                waitUntil: 'domcontentloaded',
                timeout: 20000
            });
            const title = await page.title();
            return `Searched Google for "${q}" (${title})`;
        }

        if (action === 'get_text') {
            const text = await page.evaluate(() => {
                const body = document.body ? document.body.innerText : '';
                return body.replace(/\s+/g, ' ').trim().slice(0, 2000);
            });
            return text || '(No visible text on page)';
        }

        if (action === 'click_text') {
            const target = String(params.text || '').trim();
            if (!target) throw new Error('Missing visible text for click_text.');
            await page.getByText(target, { exact: false }).first().click({ timeout: 10000 });
            return `Clicked "${target}" on ${page.url()}`;
        }

        if (action === 'fill') {
            const selector = String(params.selector || '').trim();
            const value = String(params.text || '');
            if (!selector) throw new Error('Missing CSS selector for fill.');
            await page.locator(selector).first().fill(value, { timeout: 10000 });
            return `Filled "${selector}"`;
        }

        throw new Error(`Unknown browser_task action: ${action}`);
    }

    async close() {
        try {
            if (this.browser) await this.browser.close();
        } catch {}
        this.browser = null;
        this.page = null;
    }
}

module.exports = BrowserAutomationService;
