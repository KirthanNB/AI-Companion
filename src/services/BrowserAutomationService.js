// src/services/BrowserAutomationService.js
// Tier 2 semantic Playwright browser automation using an indexed Accessibility Tree ([ref: e1]).
// Automatically connects to Chrome via CDP (port 9222) so it reuses real Chrome tabs & logins;
// falls back cleanly to Playwright Chromium if Chrome CDP is unavailable.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const CDP_PORT = Number(process.env.CHROME_CDP_PORT) || 9222;
const CDP_URL = `http://127.0.0.1:${CDP_PORT}`;

function formatBrowserElements(elements = []) {
    return elements
        .map((el) => {
            const label = el.name ? ` "${String(el.name).replace(/\s+/g, ' ').trim().slice(0, 90)}"` : '';
            const val = el.value ? ` [value: "${String(el.value).slice(0, 40)}"]` : '';
            const extra = el.disabled ? ' [disabled]' : '';
            return `- ${el.role}${label}${val}${extra} [ref: ${el.ref}]`;
        })
        .join('\n');
}

function findChromeExecutable() {
    if (process.platform === 'win32') {
        const candidates = [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
        ];
        return candidates.find((p) => p && fs.existsSync(p)) || null;
    }
    return null;
}

async function isCdpReady() {
    try {
        const res = await fetch(`${CDP_URL}/json/version`);
        return res.ok;
    } catch {
        return false;
    }
}

async function launchChromeWithCdp(profileDir) {
    const exe = findChromeExecutable();
    if (!exe) return false;
    try {
        const args = [`--remote-debugging-port=${CDP_PORT}`, '--no-first-run', '--no-default-browser-check'];
        if (profileDir) args.push(`--user-data-dir=${profileDir}`);
        const child = spawn(exe, args, {
            detached: true,
            stdio: 'ignore',
            shell: false
        });
        child.unref();

        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
            if (await isCdpReady()) return true;
            await new Promise((r) => setTimeout(r, 250));
        }
    } catch (err) {
        console.warn('[BrowserAutomation] Auto-launch Chrome CDP failed:', err.message);
    }
    return false;
}

class BrowserAutomationService {
    constructor({ headless = false, profileDir = null } = {}) {
        this.headless = headless;
        this.profileDir = profileDir;
        this.browser = null;
        this.page = null;
        this.connectedVia = null; // 'cdp' | 'playwright'
        this.lastSnapshot = null;
        this.lastUrl = '';
    }

    setLastUrl(url) {
        if (url && /^https?:\/\//i.test(url)) {
            this.lastUrl = url;
        }
    }

    async _ensurePage() {
        // When connected over CDP, pick the most recent active non-devtools page
        if (this.browser && this.connectedVia === 'cdp') {
            try {
                const contexts = this.browser.contexts();
                const pages = contexts.flatMap((c) => c.pages()).filter((p) => !p.isClosed() && !p.url().startsWith('devtools://'));
                if (pages.length > 0) {
                    const nonBlank = pages.find((p) => p.url() && p.url() !== 'about:blank');
                    this.page = nonBlank || pages[pages.length - 1];
                    return this.page;
                }
            } catch {
                this.browser = null;
                this.page = null;
            }
        }

        if (this.page && !this.page.isClosed()) return this.page;

        let playwright;
        try {
            playwright = require('playwright');
        } catch {
            throw new Error('Playwright is not installed. Run: npm install playwright');
        }

        // 1. Try attaching to an already-running Chrome with CDP enabled
        if (await isCdpReady()) {
            try {
                this.browser = await playwright.chromium.connectOverCDP(CDP_URL);
                this.connectedVia = 'cdp';
                const pages = this.browser.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed());
                this.page = pages.find((p) => p.url() !== 'about:blank') || pages[0] || await this.browser.contexts()[0].newPage();
                console.log(`[BrowserAutomation] Connected to existing Chrome via CDP (${this.page.url()})`);
                return this.page;
            } catch (err) {
                console.warn('[BrowserAutomation] CDP connect failed:', err.message);
            }
        }

        // 2. Auto-launch installed Chrome with CDP (zero manual setup)
        if (!this.headless && await launchChromeWithCdp(this.profileDir)) {
            try {
                this.browser = await playwright.chromium.connectOverCDP(CDP_URL);
                this.connectedVia = 'cdp';
                const ctx = this.browser.contexts()[0];
                const pages = ctx.pages().filter((p) => !p.isClosed());
                this.page = pages[0] || await ctx.newPage();
                console.log(`[BrowserAutomation] Auto-launched Chrome with CDP on port ${CDP_PORT}`);
                return this.page;
            } catch (err) {
                console.warn('[BrowserAutomation] CDP attach after launch failed:', err.message);
            }
        }

        // 3. Fallback: Playwright bundled Chromium
        try {
            this.browser = await playwright.chromium.launch({ headless: this.headless });
            this.connectedVia = 'playwright';
            const context = await this.browser.newContext({ viewport: { width: 1280, height: 800 } });
            this.page = await context.newPage();
            console.log('[BrowserAutomation] Launched bundled Playwright Chromium fallback');
            return this.page;
        } catch (err) {
            throw new Error(
                `Failed to launch browser (${err.message}). If browsers are missing, run: npx playwright install chromium`
            );
        }
    }

    async snapshot({ maxItems = 150 } = {}) {
        const page = await this._ensurePage();

        // Auto-navigate away from about:blank if the user just opened a URL
        if ((!page.url() || page.url() === 'about:blank') && this.lastUrl) {
            try {
                await page.goto(this.lastUrl, { waitUntil: 'domcontentloaded', timeout: 15000 });
            } catch {}
        }

        const result = await page.evaluate((limit) => {
            document.querySelectorAll('[data-glitch-ref]').forEach((el) => el.removeAttribute('data-glitch-ref'));

            const selector = [
                'a[href]',
                'button',
                'input:not([type="hidden"])',
                'textarea',
                'select',
                '[role="button"]',
                '[role="link"]',
                '[role="textbox"]',
                '[role="searchbox"]',
                '[role="tab"]',
                '[role="menuitem"]',
                '[role="checkbox"]',
                '[role="option"]',
                '[contenteditable="true"]',
                'ytd-video-renderer a#video-title'
            ].join(',');

            const nodes = Array.from(document.querySelectorAll(selector));
            const seen = new Set();
            const elements = [];
            let idx = 1;

            const isVisible = (el) => {
                const style = window.getComputedStyle(el);
                if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
                    return false;
                }
                const rect = el.getBoundingClientRect();
                return rect.width > 1 && rect.height > 1 && rect.bottom >= 0 && rect.top <= window.innerHeight + 600;
            };

            const getRole = (el) => {
                const explicit = el.getAttribute('role');
                if (explicit) return explicit.toLowerCase();
                const tag = el.tagName.toLowerCase();
                if (tag === 'a') return 'link';
                if (tag === 'button') return 'button';
                if (tag === 'textarea') return 'textbox';
                if (tag === 'select') return 'combobox';
                if (tag === 'input') {
                    const t = (el.getAttribute('type') || 'text').toLowerCase();
                    if (t === 'search') return 'searchbox';
                    if (t === 'submit' || t === 'button') return 'button';
                    if (t === 'checkbox') return 'checkbox';
                    if (t === 'radio') return 'radio';
                    return 'textbox';
                }
                return el.isContentEditable ? 'textbox' : tag;
            };

            const getName = (el) => {
                const candidates = [
                    el.getAttribute('aria-label'),
                    el.getAttribute('title'),
                    el.getAttribute('placeholder'),
                    el.innerText,
                    el.textContent,
                    el.getAttribute('alt'),
                    el.getAttribute('name')
                ];
                for (const c of candidates) {
                    const cleaned = String(c || '').replace(/\s+/g, ' ').trim();
                    if (cleaned) return cleaned.slice(0, 100);
                }
                return '';
            };

            for (const el of nodes) {
                if (elements.length >= limit) break;
                if (seen.has(el) || !isVisible(el)) continue;
                seen.add(el);

                const name = getName(el);
                const role = getRole(el);
                const value = ('value' in el && el.value) ? String(el.value).slice(0, 50) : '';
                if (!name && !value && role !== 'textbox' && role !== 'searchbox') continue;

                const ref = `e${idx++}`;
                el.setAttribute('data-glitch-ref', ref);
                elements.push({
                    ref,
                    role,
                    name,
                    value,
                    disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true')
                });
            }

            return {
                url: window.location.href,
                title: document.title,
                elements
            };
        }, maxItems);

        const tree = formatBrowserElements(result.elements);
        const needsVisionFallback = result.elements.length < 2;

        this.lastSnapshot = {
            url: result.url,
            title: result.title,
            elements: result.elements,
            tree,
            needsVisionFallback,
            connectedVia: this.connectedVia,
            reason: needsVisionFallback
                ? 'Page did not expose enough semantic/interactive elements.'
                : null
        };
        return this.lastSnapshot;
    }

    async clickRef(ref) {
        const page = await this._ensurePage();
        const locator = page.locator(`[data-glitch-ref="${ref}"]`).first();
        await locator.click({ timeout: 10000 });
        await page.waitForTimeout(350);
        return `Clicked [${ref}] on ${page.url()}`;
    }

    async fillRef(ref, text, { pressEnter = false } = {}) {
        const page = await this._ensurePage();
        const locator = page.locator(`[data-glitch-ref="${ref}"]`).first();
        await locator.fill(String(text || ''), { timeout: 10000 });
        if (pressEnter) {
            await locator.press('Enter');
            await page.waitForTimeout(500);
        }
        return `Filled [${ref}] with "${String(text || '').slice(0, 40)}"${pressEnter ? ' and pressed Enter' : ''}`;
    }

    async pressKey(key) {
        const page = await this._ensurePage();
        await page.keyboard.press(String(key || 'Enter'));
        await page.waitForTimeout(250);
        return `Pressed "${key}" in browser`;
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
            this.setLastUrl(url);
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
            const snap = await this.snapshot();
            return `Navigated to ${snap.url} (${snap.title})\n${snap.tree.slice(0, 1800)}`;
        }

        if (action === 'search_google') {
            const q = String(params.text || params.url || '').trim();
            if (!q) throw new Error('Missing search text for search_google.');
            const url = `https://www.google.com/search?q=${encodeURIComponent(q)}`;
            this.setLastUrl(url);
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
            const snap = await this.snapshot();
            return `Searched Google for "${q}"\n${snap.tree.slice(0, 1800)}`;
        }

        if (action === 'snapshot') {
            const snap = await this.snapshot();
            return `URL: ${snap.url}\nTitle: ${snap.title}\n${snap.tree.slice(0, 2200)}`;
        }

        if (action === 'click_ref') {
            if (!params.ref) throw new Error('Missing ref for click_ref.');
            return await this.clickRef(params.ref);
        }

        if (action === 'fill_ref') {
            if (!params.ref) throw new Error('Missing ref for fill_ref.');
            return await this.fillRef(params.ref, params.text || '', {
                pressEnter: Boolean(params.pressEnter)
            });
        }

        if (action === 'press_key') {
            return await this.pressKey(params.key || params.text || 'Enter');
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

        throw new Error(`Unknown browser_task action: ${action}`);
    }

    async close() {
        try {
            // Only close bundled Playwright browser; detach from user's Chrome CDP without killing it
            if (this.browser && this.connectedVia !== 'cdp') {
                await this.browser.close();
            }
        } catch {}
        this.browser = null;
        this.page = null;
        this.connectedVia = null;
        this.lastSnapshot = null;
    }
}

module.exports = { BrowserAutomationService, formatBrowserElements, CDP_PORT, CDP_URL };
