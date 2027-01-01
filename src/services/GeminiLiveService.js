const { WebSocket } = require('ws');
const EventEmitter = require('events');
const { LIVE_MODEL, VAD_CONFIG } = require('../../config/apiConfig');
const { getGeminiDeclarations, isBackgroundTool } = require('../core/ToolRegistry');

class GeminiLiveService extends EventEmitter {
    constructor(apiKey, voiceName = 'Aoede') {
        super();
        this.apiKey = apiKey;
        this.voiceName = voiceName;
        this.ws = null;
        this.isActive = false;
        this.isReady = false;
        this.actionHandler = async () => 'Action handler not configured';
        this.automationRunner = null;
        this.contextText = '';
        this.model = LIVE_MODEL;
        this.visionEnabled = false;
    }

    setActionHandler(handler) {
        this.actionHandler = handler;
    }

    setAutomationRunner(runner) {
        this.automationRunner = runner;
    }

    setContextText(text) {
        this.contextText = String(text || '').trim();
    }

    notify(text) {
        if (!text || !this.isActive || !this.isReady || !this.ws || this.ws.readyState !== 1) {
            return false;
        }
        this.ws.send(JSON.stringify({
            client_content: {
                turns: [{
                    role: 'user',
                    parts: [{ text: `SYSTEM_UPDATE: Briefly inform the user: ${text}` }]
                }],
                turn_complete: true
            }
        }));
        return true;
    }

    _setStatus(state, detail = '') {
        this.emit('status', { state, detail });
    }

    setVisionEnabled(enabled) {
        this.visionEnabled = enabled;
        if (this.isActive && this.isReady && this.ws && this.ws.readyState === 1) {
            const stateMsg = enabled
                ? 'SYSTEM: Vision Mode ON. You can see the screen.'
                : 'SYSTEM: Vision Mode OFF. You cannot see the screen.';
            this.ws.send(JSON.stringify({
                client_content: {
                    turns: [{ role: 'user', parts: [{ text: stateMsg }] }],
                    turn_complete: true
                }
            }));
        }
    }

    start() {
        if (this.isActive) return;

        const host = 'generativelanguage.googleapis.com';
        const wsPath = `/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${this.apiKey}`;
        const url = `wss://${host}${wsPath}`;

        console.log(`[GeminiLive] Connecting (${this.model})...`);
        this._setStatus('connecting', 'Connecting...');

        try {
            this.ws = new WebSocket(url);
        } catch (e) {
            console.error('[GeminiLive] WebSocket creation failed:', e.message);
            this._setStatus('error', e.message);
            this.emit('error', e.message);
            return;
        }

        this.ws.on('open', () => {
            console.log('[GeminiLive] Connected');
            this.isActive = true;
            this.isReady = false;
            this._sendInitialSetup();
        });

        this.ws.on('message', async (data) => {
            await this._handleMessage(data);
        });

        this.ws.on('close', (code, reason) => {
            const reasonStr = reason ? reason.toString() : '';
            console.log(`[GeminiLive] Disconnected. Code: ${code}, Reason: ${reasonStr}`);
            this.isActive = false;
            this.isReady = false;
            this._setStatus('idle', 'Offline');
            this.emit('closed', { code, reason: reasonStr });
        });

        this.ws.on('error', (err) => {
            console.error('[GeminiLive] Error:', err.message);
            this.isActive = false;
            this.isReady = false;
            this._setStatus('error', err.message);
            this.emit('error', err.message);
        });
    }

    stop() {
        if (this.ws) {
            try { this.ws.close(1000, 'User toggled off'); } catch {}
            this.ws = null;
        }
        this.isActive = false;
        this.isReady = false;
        this._setStatus('idle', 'Offline');
    }

    sendAudioChunk(base64Audio) {
        if (!this.isActive || !this.isReady || !this.ws || this.ws.readyState !== 1) return;
        this.ws.send(JSON.stringify({
            realtime_input: {
                media_chunks: [{
                    mime_type: 'audio/pcm;rate=16000',
                    data: base64Audio
                }]
            }
        }));
    }

    sendImageChunk(base64Image) {
        if (!this.isActive || !this.isReady || !this.ws || this.ws.readyState !== 1) return;
        this.ws.send(JSON.stringify({
            realtime_input: {
                media_chunks: [{
                    mime_type: 'image/jpeg',
                    data: base64Image
                }]
            }
        }));
    }

    _sendInitialSetup() {
        const basePrompt = [
            "You are 'Glitch', a witty, lightning-fast AI desktop companion.",
            "Reply IMMEDIATELY in ONE short, punchy sentence — never ramble. While background work runs, stay quiet after a quick 2–3 word ack until it finishes or needs permission.",
            "TIER 1 FIRST (instant): to open folders like Downloads, Documents, Desktop, or custom names like Rohith, ALWAYS call open_folder directly (reuses existing Explorer tab by default). To switch Chrome tabs (e.g. Classroom, YouTube), ALWAYS call switch_tab(tabName) in ONE step — never guess ctrl+tab or ctrl+1..9. To open a website, call open_url. To bring an app to front, call focus_window.",
            "UI AUTOMATION (YouTube play, WhatsApp Web, forms, native apps): use execute_goal(goal) as your single primary goal tool — it runs batched multi-step actions, verifies with the unified Freefall-grade UIA worker (CacheRequest + AutomationId + no-mouse InvokePattern/PostMessage + 25ms readback), and asks permission before sending messages.",
            "When a goal asks the user a question or requests permission, ask aloud and forward their answer with respond_to_goal(reply). If the user says stop/cancel, call stop_goal().",
            "Only call request_screen_share(action='start', reason=...) if an app lacks accessibility IDs or truly needs live visual viewing; it asks the user for permission."
        ].join(' ');
        const fullPrompt = this.contextText
            ? `${basePrompt}\n\n${this.contextText}`
            : basePrompt;

        const setupMsg = {
            setup: {
                model: `models/${this.model}`,
                system_instruction: {
                    parts: [{
                        text: fullPrompt
                    }]
                },
                generation_config: {
                    response_modalities: ['AUDIO'],
                    speech_config: {
                        voice_config: {
                            prebuilt_voice_config: {
                                voice_name: this.voiceName
                            }
                        }
                    }
                },
                realtime_input_config: {
                    automatic_activity_detection: {
                        disabled: false,
                        start_of_speech_sensitivity: VAD_CONFIG.startSensitivity,
                        end_of_speech_sensitivity: VAD_CONFIG.endSensitivity,
                        prefix_padding_ms: VAD_CONFIG.prefixPaddingMs,
                        silence_duration_ms: VAD_CONFIG.silenceDurationMs
                    }
                },
                tools: [{
                    function_declarations: getGeminiDeclarations()
                }]
            }
        };
        this.ws.send(JSON.stringify(setupMsg));
    }

    async _handleMessage(data) {
        try {
            const response = JSON.parse(data.toString());

            if (response.setupComplete) {
                this.isReady = true;
                this._setStatus('listening', 'Listening');
                this.emit('ready');
                return;
            }

            if (response.error) {
                console.error('[GeminiLive] Server error:', JSON.stringify(response.error));
                const msg = response.error.message || 'Live API error';
                this._setStatus('error', msg);
                this.emit('error', msg);
                return;
            }

            if (response.toolCall) {
                await this._handleToolCall(response.toolCall);
            }

            if (response.serverContent) {
                if (response.serverContent.interrupted) {
                    this.emit('interrupted');
                    this._setStatus('listening', 'Listening');
                }
                if (response.serverContent.turnComplete) {
                    this._setStatus('listening', 'Listening');
                }
                const parts = response.serverContent.modelTurn?.parts || [];
                for (const part of parts) {
                    if (part.inlineData && part.inlineData.mimeType?.startsWith('audio/')) {
                        this._setStatus('speaking', 'Speaking');
                        this.emit('audio', part.inlineData.data);
                    }
                }
            }
        } catch (e) {
            console.error('[GeminiLive] Error parsing message:', e);
        }
    }

    async _waitForNotepadAndPaste(text) {
        const EnhancedAutomationService = require('./EnhancedAutomationService');
        const auto = new EnhancedAutomationService();
        const deadline = Date.now() + 4500;

        while (Date.now() < deadline) {
            const win = await auto.findWindow('notepad');
            if (win) {
                try { await auto.focusWindow('notepad'); } catch {}
                await new Promise(r => setTimeout(r, 150));
                await this.actionHandler({ type: 'paste', text });
                return;
            }
            await new Promise(r => setTimeout(r, 250));
        }
        // Only abort instead of pasting blindly into an unrelated focused window
        console.warn('[GeminiLive] Notepad did not appear in time; paste skipped safely.');
    }

    async _executeTool(call) {
        try {
            const actionMap = {
                open_url: () => ({ type: 'open', url: call.args.url }),
                open_folder: () => ({ type: 'open_folder', folder: call.args.folder, newWindow: Boolean(call.args.newWindow), inNewTab: Boolean(call.args.inNewTab) }),
                switch_tab: () => ({ type: 'switch_tab', tabName: call.args.tabName, windowTitle: call.args.windowTitle || 'Chrome' }),
                google_search: () => ({ type: 'search', query: call.args.query }),
                launch_app: () => ({ type: 'app', app: call.args.appName }),
                type_text: () => ({ type: 'type', text: call.args.text, pressEnter: Boolean(call.args.pressEnter) }),
                press_key: () => ({ type: 'pressKey', key: call.args.key, repeat: call.args.repeat || 1 }),
                ui_list: () => ({
                    type: 'ui_list',
                    windowTitle: call.args.windowTitle || '',
                    maxElements: call.args.maxElements || 50
                }),
                ui_click: () => ({
                    type: 'ui_click',
                    name: call.args.name,
                    controlType: call.args.controlType || '',
                    windowTitle: call.args.windowTitle || ''
                }),
                ui_fill: () => ({
                    type: 'ui_fill',
                    name: call.args.name || '',
                    value: call.args.value,
                    windowTitle: call.args.windowTitle || '',
                    pressEnter: Boolean(call.args.pressEnter)
                }),
                scroll: () => ({
                    type: 'scroll',
                    direction: call.args.direction || 'down',
                    amount: call.args.amount || 4
                }),
                focus_window: () => ({
                    type: 'focus_window',
                    title: call.args.title
                }),
                desktop_ui: () => ({
                    type: 'desktop_ui',
                    action: call.args.action,
                    windowTitle: call.args.windowTitle || '',
                    ref: call.args.ref,
                    text: call.args.text,
                    pressEnter: Boolean(call.args.pressEnter)
                }),
                run_agent_task: () => ({
                    type: 'agent_task',
                    goal: call.args.goal,
                    mode: call.args.mode || 'desktop',
                    windowTitle: call.args.windowTitle || ''
                }),
                execute_goal: () => ({
                    type: 'execute_goal',
                    goal: call.args.goal
                }),
                respond_to_goal: () => ({
                    type: 'respond_to_goal',
                    reply: call.args.reply
                }),
                stop_goal: () => ({
                    type: 'stop_goal'
                }),
                create_project: () => ({
                    type: 'project',
                    name: call.args.name,
                    description: call.args.description || '',
                    projectType: call.args.projectType || null
                }),
                file_action: () => ({
                    type: 'file',
                    operation: call.args.operation,
                    path: call.args.path,
                    content: call.args.content
                }),
                run_shell: () => ({
                    type: 'shell',
                    command: call.args.command,
                    cwd: call.args.cwd
                }),
                browser_task: () => ({
                    type: 'browser',
                    action: call.args.action,
                    url: call.args.url,
                    ref: call.args.ref,
                    text: call.args.text,
                    key: call.args.key,
                    pressEnter: Boolean(call.args.pressEnter)
                }),
                memory_save: () => ({
                    type: 'memory_save',
                    key: call.args.key || null,
                    text: call.args.text
                }),
                memory_search: () => ({
                    type: 'memory_search',
                    query: call.args.query
                }),
                list_tasks: () => ({ type: 'list_tasks' }),
                capture_screen: () => ({
                    type: 'capture_screen',
                    reason: call.args.reason || ''
                }),
                request_screen_share: () => ({
                    type: 'request_screen_share',
                    action: call.args.action || 'start',
                    reason: call.args.reason || 'Glitch wants to watch your screen to help with this task.'
                })
            };

            if (call.name === 'write_note') {
                await this.actionHandler({ type: 'app', app: 'notepad' });
                // Wait for Notepad window asynchronously instead of blind setTimeout race
                this._waitForNotepadAndPaste(call.args.text).catch((err) => {
                    console.warn('[GeminiLive] write_note failed:', err.message);
                });
                return { output: 'Opening Notepad and waiting until ready to paste your note.' };
            }

            const buildAction = actionMap[call.name];
            if (!buildAction) {
                return { error: `Unknown tool: ${call.name}` };
            }

            const action = buildAction();

            // Decoupled background execution so heavy tools never stall Live Voice
            if (isBackgroundTool(call.name) && this.automationRunner) {
                const task = this.automationRunner.enqueue({
                    name: call.name,
                    label: `${call.name}(${call.args?.name || call.args?.command || call.args?.action || call.args?.path || ''})`,
                    run: () => this.actionHandler(action)
                });
                return {
                    status: 'started_in_background',
                    taskId: task.id,
                    output: `Started ${call.name} in the background (${task.id}). I'll let you know when it's done.`
                };
            }

            const output = await this.actionHandler(action);
            return typeof output === 'object' ? output : { output: output || `${call.name} completed` };
        } catch (e) {
            return { error: e.message };
        }
    }

    async _handleToolCall(toolCall) {
        const functionCalls = toolCall.functionCalls;
        if (!functionCalls || functionCalls.length === 0) return;

        const names = functionCalls.map(c => c.name).join(', ');
        this._setStatus('executing', names);

        const responses = await Promise.all(
            functionCalls.map(async (call) => ({
                name: call.name,
                id: call.id,
                response: { result: await this._executeTool(call) }
            }))
        );

        if (this.ws && this.ws.readyState === 1) {
            this.ws.send(JSON.stringify({
                tool_response: {
                    function_responses: responses
                }
            }));
        }
    }
}

module.exports = GeminiLiveService;
