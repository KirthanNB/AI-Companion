// src/core/AgenticLoop.js
// Real semantic Observe -> Reason -> Act -> Verify agentic loop.
// Uses Accessibility / UIA trees ([ref: e1] / [ref: w1]) instead of brittle macros or blind coordinates.
// Escalates to screen sharing only when the target UI does not expose semantic elements.

const { TASK_MODEL_PRIORITIES, USE_PLAYWRIGHT_CDP } = require('../../config/apiConfig');
const { sharedTokenTracker } = require('./TokenTracker');

const SYSTEM_PROMPT = `You are Glitch's autonomous UI Task Agent.
You receive a user GOAL and a structured accessibility snapshot of the current browser page or Windows app.
Every interactive element has a short ref ID like [ref: e1] (browser) or [ref: w1] (desktop).

Respond ONLY with a single JSON object (no markdown fences, no extra prose) choosing ONE next step:
- {"action": "navigate", "url": "https://...", "reason": "..."}  (browser mode only)
- {"action": "click_ref", "ref": "e3", "verify": "short expected change", "reason": "..."}
- {"action": "fill_ref", "ref": "e1", "text": "...", "pressEnter": true, "verify": "short expected change", "reason": "..."}
- {"action": "press_key", "key": "Enter", "reason": "..."}
- {"action": "ask_permission", "capability": "send_message|form_submit", "detail": "exact message/action to confirm", "reason": "..."}
- {"action": "request_screen_share", "reason": "why accessibility elements are not enough"}
- {"action": "done", "summary": "concise result for the user"}
- {"action": "fail", "summary": "why the goal cannot be completed"}

Safety & quality rules:
1. NEVER guess pixel coordinates — always use a valid [ref] from the latest snapshot.
2. ALWAYS call ask_permission BEFORE sending a message (WhatsApp/email/etc.) or submitting sensitive forms.
3. After acting, inspect the NEXT snapshot to verify the action worked before saying "done".
4. If no matching semantic elements exist, call request_screen_share instead of clicking blindly.`;

async function callGeminiTaskModel({ apiKey, models = TASK_MODEL_PRIORITIES, prompt }) {
    if (!apiKey) throw new Error('Missing Gemini API key for AgenticLoop.');
    let lastError = null;

    for (const model of models) {
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
                const res = await fetch(url, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
                        contents: [{ role: 'user', parts: [{ text: prompt }] }],
                        generationConfig: {
                            responseMimeType: 'application/json',
                            temperature: 0.1
                        }
                    })
                });

                if (!res.ok) {
                    lastError = new Error(`Model ${model} HTTP ${res.status}`);
                    if ((res.status === 503 || res.status === 429) && attempt === 1) {
                        await new Promise((r) => setTimeout(r, 800));
                        continue;
                    }
                    break;
                }
                const json = await res.json();
                const tokens = json?.usageMetadata?.totalTokenCount;
                if (typeof tokens === 'number') {
                    sharedTokenTracker.record(model, tokens);
                    console.log(`📊 [AgenticLoop:${model}] ${tokens} tokens (session: ${sharedTokenTracker.totalTokens})`);
                }
                const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                if (!text) {
                    lastError = new Error(`Model ${model} returned empty output.`);
                    break;
                }
                return JSON.parse(text);
            } catch (err) {
                lastError = err;
                break;
            }
        }
    }

    throw lastError || new Error('All task models failed.');
}

class AgenticLoop {
    constructor({
        apiKey = null,
        browserService = null,
        desktopUIAService = null,
        permissionService = null,
        promptPermission = null,
        callModel = null,
        maxSteps = 10,
        onStep = null,
        onStart = null,
        onStop = null
    } = {}) {
        this.apiKey = apiKey;
        this.browserService = browserService;
        this.desktopUIAService = desktopUIAService;
        this.permissionService = permissionService;
        this.promptPermission = promptPermission;
        this.callModel = callModel || ((opts) => callGeminiTaskModel({ apiKey: this.apiKey, ...opts }));
        this.maxSteps = maxSteps;
        this.onStep = onStep;
        this.onStart = onStart;
        this.onStop = onStop;
        this.active = false;
        this.paused = false;
        this._queue = Promise.resolve();
    }

    setApiKey(apiKey) {
        this.apiKey = apiKey;
    }

    /** Called immediately on double-Escape emergency pause. */
    pause(reason = 'Paused by user (double Escape).') {
        this.paused = true;
        this.pauseReason = reason;
    }

    isActive() {
        return this.active;
    }

    async run(opts = {}) {
        // Sequential lock: never let two agentic UI tasks collide over the same window/refs
        const job = this._queue.then(() => this._runSingle(opts));
        this._queue = job.catch(() => {});
        return job;
    }

    async _runSingle({ goal, mode = 'desktop', windowTitle = '' } = {}) {
        const cleanGoal = String(goal || '').trim();
        if (!cleanGoal) return { status: 'failed', summary: 'No goal provided.' };

        // Freefall-style unified default: when USE_PLAYWRIGHT_CDP is false, route Chrome/web
        // through Windows UIA on the user's real Chrome window (never a separate blank window).
        const effectiveMode = (mode === 'browser' && !USE_PLAYWRIGHT_CDP && this.desktopUIAService)
            ? 'desktop'
            : mode;

        this.active = true;
        this.paused = false;
        this.pauseReason = '';
        if (typeof this.onStart === 'function') this.onStart();

        const history = [];

        try {
            for (let step = 1; step <= this.maxSteps; step++) {
                if (this.paused) {
                    return { status: 'paused', summary: this.pauseReason || 'Paused by user.' };
                }

                // 1. OBSERVE semantic tree (Accessibility / UIA)
                const snapshot = effectiveMode === 'desktop'
                    ? await this.desktopUIAService.snapshot({ windowTitle })
                    : await this.browserService.snapshot();

                const isBlankBrowserPage = effectiveMode === 'browser' && (!snapshot.url || snapshot.url === 'about:blank');

                if (snapshot.needsVisionFallback && !isBlankBrowserPage) {
                    return {
                        status: 'needs_screen_share',
                        summary: snapshot.reason || 'UI did not expose accessibility IDs. Requesting screen share.',
                        steps: step - 1
                    };
                }

                const contextLines = [
                    `MODE: ${effectiveMode}`,
                    `GOAL: ${cleanGoal}`,
                    `STEP: ${step}/${this.maxSteps}`,
                    snapshot.url ? `URL: ${snapshot.url}` : null,
                    snapshot.title || snapshot.windowTitle ? `TITLE: ${snapshot.title || snapshot.windowTitle}` : null,
                    isBlankBrowserPage ? 'NOTE: The isolated Playwright browser is currently blank (about:blank). Call navigate with the target URL first!' : null,
                    history.length > 0 ? `RECENT ACTIONS:\n${history.slice(-5).join('\n')}` : null,
                    `ACCESSIBILITY TREE:\n${(snapshot.tree || '(empty)').slice(0, 3500)}`
                ].filter(Boolean);

                // 2. REASON next semantic step
                const decision = await this.callModel({ prompt: contextLines.join('\n\n') });
                if (this.paused) {
                    return { status: 'paused', summary: this.pauseReason || 'Paused by user.' };
                }

                if (typeof this.onStep === 'function') {
                    this.onStep({ step, decision });
                }

                const action = String(decision?.action || '').toLowerCase();

                if (action === 'done') {
                    return { status: 'completed', summary: decision.summary || 'Task completed.', steps: step };
                }
                if (action === 'fail') {
                    return { status: 'failed', summary: decision.summary || 'Task failed.', steps: step };
                }
                if (action === 'request_screen_share') {
                    return {
                        status: 'needs_screen_share',
                        summary: decision.reason || 'Need live screen sharing to continue.',
                        steps: step
                    };
                }

                if (action === 'ask_permission') {
                    const cap = decision.capability || 'sensitive_action';
                    const detail = decision.detail || decision.reason || cleanGoal;
                    const allowed = this.permissionService
                        ? await this.permissionService.check(cap, detail, this.promptPermission)
                        : false;
                    history.push(`Step ${step}: permission(${cap}) -> ${allowed ? 'ALLOWED' : 'DENIED'}`);
                    if (!allowed) {
                        return { status: 'cancelled', summary: `User denied ${cap}: ${detail}`, steps: step };
                    }
                    continue;
                }

                // 3. ACT on semantic ref (auto re-snapshot once on stale_target instead of failing)
                let outcome = '';
                try {
                    if (action === 'navigate' && effectiveMode === 'browser') {
                        outcome = await this.browserService.run({ action: 'navigate', url: decision.url });
                        outcome = outcome.split('\n')[0];
                    } else if (action === 'click_ref') {
                        outcome = effectiveMode === 'desktop'
                            ? await this.desktopUIAService.clickRef(decision.ref)
                            : await this.browserService.clickRef(decision.ref);
                    } else if (action === 'fill_ref') {
                        outcome = effectiveMode === 'desktop'
                            ? await this.desktopUIAService.fillRef(decision.ref, decision.text || '', {
                                pressEnter: Boolean(decision.pressEnter)
                            })
                            : await this.browserService.fillRef(decision.ref, decision.text || '', {
                                pressEnter: Boolean(decision.pressEnter)
                            });
                    } else if (action === 'press_key') {
                        if (effectiveMode === 'browser') {
                            outcome = await this.browserService.pressKey(decision.key || 'Enter');
                        } else {
                            const EnhancedAutomationService = require('../services/EnhancedAutomationService');
                            const input = new EnhancedAutomationService();
                            await input.pressKey(decision.key || 'enter');
                            if (this.desktopUIAService?.invalidate) this.desktopUIAService.invalidate();
                            outcome = `Pressed ${decision.key || 'enter'}`;
                        }
                    } else {
                        outcome = `Unsupported action: ${action}`;
                    }
                } catch (actErr) {
                    if (/stale/i.test(actErr.message)) {
                        outcome = `Stale element (${actErr.message}); taking fresh snapshot to recover.`;
                    } else {
                        throw actErr;
                    }
                }

                // 4. VERIFY happens via readback in the action outcome AND fresh snapshot on next loop!
                history.push(`Step ${step}: ${action} -> ${outcome}`);
            }

            return {
                status: 'incomplete',
                summary: `Reached max steps (${this.maxSteps}) without finishing.`,
                steps: this.maxSteps
            };
        } finally {
            this.active = false;
            if (typeof this.onStop === 'function') this.onStop();
        }
    }
}

module.exports = { AgenticLoop, SYSTEM_PROMPT };
