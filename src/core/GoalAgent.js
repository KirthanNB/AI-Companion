// src/core/GoalAgent.js
// Fast, general-purpose Observe -> Think (multi-action batch) -> Act -> Verify goal executor.
// Still 100% model-driven (no hardcoded app scripts), but executes coherent action batches
// per turn, caches the working model, uses tight timeouts, and caps steps to stay snappy.

const EventEmitter = require('events');
const { TASK_MODEL_PRIORITIES } = require('../../config/apiConfig');
const { sharedTokenTracker } = require('./TokenTracker');

const MAX_STEPS = 6;
const STEP_TIMEOUT_MS = 25000;

class GoalAgent extends EventEmitter {
    constructor({ apiKey, observe, executeAction, logger = console.log } = {}) {
        super();
        this.apiKey = apiKey || null;
        this.observe = observe;
        this.executeAction = executeAction;
        this.log = logger;
        this.models = [...TASK_MODEL_PRIORITIES];
        this._cachedModel = null;
        this.active = false;
        this.waitingForUser = false;
        this.goal = '';
        this.history = [];
        this._pendingReplyResolve = null;
        this._abortToken = 0;
    }

    setApiKey(key) {
        this.apiKey = key || null;
    }

    getStatus() {
        return {
            active: this.active,
            waitingForUser: this.waitingForUser,
            goal: this.goal,
            steps: this.history.length
        };
    }

    stop() {
        if (!this.active) return false;
        this._abortToken++;
        this.active = false;
        this.waitingForUser = false;
        if (this._pendingReplyResolve) {
            const resolve = this._pendingReplyResolve;
            this._pendingReplyResolve = null;
            resolve(null);
        }
        this.log('🛑 Goal stopped.');
        this.emit('stopped', { goal: this.goal });
        return true;
    }

    respond(reply) {
        if (!this.waitingForUser || !this._pendingReplyResolve) {
            return { ok: false, message: 'No active goal is waiting for a reply.' };
        }
        const text = String(reply || '').trim();
        this.waitingForUser = false;
        const resolve = this._pendingReplyResolve;
        this._pendingReplyResolve = null;
        resolve(text);
        return { ok: true, message: `Resumed goal with user reply: "${text}"` };
    }

    start(goal) {
        const cleanGoal = String(goal || '').trim();
        if (!cleanGoal) {
            return { started: false, message: 'Goal description is required.' };
        }
        if (!this.apiKey) {
            return { started: false, message: 'Missing Gemini API key for GoalAgent.' };
        }

        // Ignore duplicate call for the exact same in-flight goal instead of killing it mid-run
        if (this.active && this.goal.toLowerCase() === cleanGoal.toLowerCase()) {
            this.log(`⏳ Goal already running: "${this.goal}"`);
            return { started: true, alreadyRunning: true, goal: this.goal };
        }

        if (this.active) {
            this.stop();
        }

        const token = ++this._abortToken;
        this.active = true;
        this.waitingForUser = false;
        this.goal = cleanGoal;
        this.history = [];

        this.log(`🧠 Goal started: "${cleanGoal}"`);
        this.emit('started', { goal: cleanGoal });

        this._runLoop(cleanGoal, token).catch((err) => {
            if (token !== this._abortToken) return;
            this.active = false;
            this.waitingForUser = false;
            this.log(`❌ Goal failed: ${err.message}`);
            this.emit('failed', { goal: cleanGoal, error: err.message });
        });

        return { started: true, goal: cleanGoal };
    }

    async _runLoop(goal, token) {
        for (let step = 1; step <= MAX_STEPS; step++) {
            if (!this.active || token !== this._abortToken) return;
            const t0 = Date.now();
            this.emit('status', { state: 'executing', detail: `Step ${step}/${MAX_STEPS}` });

            // 1. OBSERVE (fast parallel capture)
            const obs = await this.observe();
            if (!this.active || token !== this._abortToken) return;

            // 2. THINK (model may emit a batch of actions in a single turn!)
            const decision = await this._think(goal, step, obs);
            if (!this.active || token !== this._abortToken) return;

            const actions = this._normalizeActions(decision);
            if (actions.length === 0) {
                this.history.push({ step, actions: [], result: 'Invalid JSON action response' });
                continue;
            }

            this.log(`🧠 [Step ${step}] (${((Date.now() - t0) / 1000).toFixed(1)}s) ${decision.reasoning || `${actions.length} action(s)`}`);

            // 3. ACT: execute the planned batch in sequence
            const batchResults = [];
            for (const action of actions) {
                if (!this.active || token !== this._abortToken) return;
                if (!action || !action.type) continue;

                if (action.type === 'done') {
                    const summary = action.summary || decision.reasoning || 'Goal completed.';
                    this.active = false;
                    this.waitingForUser = false;
                    this.log(`✅ Goal completed in ${step} step(s): ${summary}`);
                    this.emit('completed', { goal, summary, steps: step });
                    return;
                }

                if (action.type === 'ask_user') {
                    const question = action.question || 'Should I proceed?';
                    this.waitingForUser = true;
                    this.log(`❓ Asking user: ${question}`);
                    this.emit('ask-user', { goal, question, step });

                    const reply = await new Promise((resolve) => {
                        this._pendingReplyResolve = resolve;
                    });
                    if (!this.active || token !== this._abortToken || reply === null) return;
                    batchResults.push(`ask_user -> user replied: "${reply}"`);
                    break; // Re-observe with the user's answer before acting further
                }

                let result;
                try {
                    result = await this.executeAction(action);
                } catch (err) {
                    result = `ERROR: ${err.message}`;
                }
                const text = typeof result === 'string' ? result : JSON.stringify(result);
                batchResults.push(`${action.type} -> ${text.slice(0, 140)}`);
                this.log(`⚡ ${action.type} -> ${text.slice(0, 90)}`);
            }

            this.history.push({
                step,
                actions: actions.map(a => a.type),
                result: batchResults.join(' | ').slice(0, 400)
            });
            if (this.history.length > 8) this.history = this.history.slice(-8);

            await new Promise(r => setTimeout(r, 250));
        }

        if (this.active && token === this._abortToken) {
            this.active = false;
            this.emit('failed', { goal, error: `Stopped after ${MAX_STEPS} steps without completing.` });
        }
    }

    _normalizeActions(decision) {
        if (!decision) return [];
        if (Array.isArray(decision.actions)) return decision.actions.slice(0, 8);
        if (decision.action && decision.action.type) return [decision.action];
        return [];
    }

    _buildPrompt(goal, step, obs) {
        const elements = (obs.elements || [])
            .slice(0, 35)
            .map((e, i) => `${i + 1}. [${e.controlType}] "${e.name}"`)
            .join('\n');

        const historyStr = this.history
            .map(h => `Step ${h.step} [${h.actions.join(', ')}]: ${h.result}`)
            .join('\n');

        return `
You are a fast, autonomous desktop agent. Achieve the GOAL in as FEW steps as possible by batching predictable actions together in one "actions" array.

GOAL: "${goal}"
STEP: ${step}/${MAX_STEPS} | ACTIVE WINDOW: "${obs.activeWindow || 'unknown'}"
OPEN WINDOWS: ${(obs.openWindows || []).slice(0, 12).join(', ') || 'none'}
UI CONTROLS:
${elements || '(none)'}

HISTORY:
${historyStr || '(none)'}

RULES:
- Batch up to 6 obvious sequential actions in ONE turn (example: launch an app, wait 1800ms, press ctrl+f, type the search term, wait 600ms, press enter, type the draft message, then ask_user!).
- Only pause with ask_user BEFORE irreversible actions (sending a message to someone, submitting a form/order, deleting files). Once history shows the user approved, execute and call done.
- ALWAYS prefer ui_click / ui_fill when a matching control name or id is listed in UI CONTROLS (exact, zero missed clicks). Only fall back to click (normalized 0-1000) or keyboard shortcuts if the element is not in UI CONTROLS.
- When the goal is visibly achieved, include { "type": "done", "summary": "..." }.

ACTIONS:
- { "type": "launch_app", "app": "chrome|whatsapp|edge|notepad|vscode|spotify|calculator|explorer|..." }
- { "type": "focus_window", "title": "partial title" }
- { "type": "open_url", "url": "https://..." }
- { "type": "google_search", "query": "..." }
- { "type": "ui_click", "name": "...", "controlType": "", "windowTitle": "" }
- { "type": "ui_fill", "name": "...", "value": "...", "windowTitle": "", "pressEnter": false }
- { "type": "click", "x": 500, "y": 300, "button": "left", "double": false }
- { "type": "drag", "fromX": 200, "fromY": 200, "toX": 600, "toY": 500 }
- { "type": "scroll", "direction": "down|up|left|right", "amount": 4 }
- { "type": "type", "text": "...", "pressEnter": false }
- { "type": "pressKey", "key": "ctrl+f|ctrl+w|ctrl+a|enter|tab|escape|down|up|...", "repeat": 1 }
- { "type": "browser", "action": "navigate|get_text|click_text|fill|search_google|close", "url": "", "selector": "", "text": "" }
- { "type": "wait", "ms": 1200 }
- { "type": "ask_user", "question": "Clear question for permission/input" }
- { "type": "done", "summary": "Short confirmation" }

STRICT JSON ONLY:
{ "reasoning": "brief plan", "actions": [ ... ] }
`.trim();
    }

    _shouldAttachScreenshot(obs) {
        if (!obs || !obs.screenBase64) return false;
        const elemCount = Array.isArray(obs.elements) ? obs.elements.length : 0;
        // UIA-tree-first: skip heavy screenshot when we have a healthy semantic tree
        if (elemCount < 3) return true;
        const last = this.history[this.history.length - 1];
        if (last && /fail|stale|did nothing|not found|invalid/i.test(String(last.result || ''))) {
            return true;
        }
        return false;
    }

    async _think(goal, step, obs) {
        const prompt = this._buildPrompt(goal, step, obs);
        const parts = [{ text: prompt }];
        if (this._shouldAttachScreenshot(obs)) {
            parts.push({
                inline_data: {
                    mime_type: 'image/jpeg',
                    data: obs.screenBase64
                }
            });
        }

        const body = JSON.stringify({
            contents: [{ role: 'user', parts }],
            generationConfig: {
                responseMimeType: 'application/json',
                temperature: 0.1,
                maxOutputTokens: 2048
            }
        });

        const candidates = this._cachedModel
            ? [this._cachedModel, ...this.models.filter(m => m !== this._cachedModel)]
            : this.models;

        let lastError = null;
        for (const model of candidates) {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
            // Retry once on transient 503 / 429 "high demand" spikes before falling back
            for (let attempt = 1; attempt <= 2; attempt++) {
                const controller = new AbortController();
                const timer = setTimeout(() => controller.abort(), STEP_TIMEOUT_MS);
                try {
                    const resp = await fetch(url, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body,
                        signal: controller.signal
                    });
                    const data = await resp.json();
                    if (!resp.ok) {
                        const msg = data?.error?.message || `HTTP ${resp.status} from ${model}`;
                        lastError = new Error(msg);
                        if (this._cachedModel === model) this._cachedModel = null;
                        const transient = resp.status === 503 || resp.status === 429 || /high demand|temporarily unavailable/i.test(msg);
                        if (transient && attempt === 1) {
                            await new Promise((r) => setTimeout(r, 800));
                            continue;
                        }
                        break;
                    }
                    const tokens = data?.usageMetadata?.totalTokenCount;
                    if (typeof tokens === 'number') {
                        sharedTokenTracker.record(model, tokens);
                        this.log(`📊 [GoalAgent:${model}] ${tokens} tokens (session: ${sharedTokenTracker.totalTokens})`);
                    }
                    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
                    const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
                    this._cachedModel = model;
                    return JSON.parse(cleaned);
                } catch (err) {
                    lastError = err;
                    if (this._cachedModel === model) this._cachedModel = null;
                    break;
                } finally {
                    clearTimeout(timer);
                }
            }
        }

        throw lastError || new Error('All reasoning models failed');
    }
}

module.exports = GoalAgent;
