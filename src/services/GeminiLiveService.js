const { WebSocket } = require('ws');
const EventEmitter = require('events');
const { LIVE_MODEL } = require('../../config/apiConfig');

class GeminiLiveService extends EventEmitter {
    constructor(apiKey, voiceName = 'Puck') {
        super();
        this.apiKey = apiKey;
        this.voiceName = voiceName;
        this.ws = null;
        this.isActive = false;
        this.isReady = false;
        this.actionHandler = async () => 'Action handler not configured';
        this.model = LIVE_MODEL;
        this.visionEnabled = false;
    }

    setActionHandler(handler) {
        this.actionHandler = handler;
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
        const wsPath = `/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${this.apiKey}`;
        const url = `wss://${host}${wsPath}`;

        console.log(`[GeminiLive] Connecting (${this.model})...`);

        try {
            this.ws = new WebSocket(url);
        } catch (e) {
            console.error('[GeminiLive] WebSocket creation failed:', e.message);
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
            this.emit('closed', { code, reason: reasonStr });
        });

        this.ws.on('error', (err) => {
            console.error('[GeminiLive] Error:', err.message);
            this.isActive = false;
            this.isReady = false;
            this.emit('error', err.message);
        });
    }

    stop() {
        if (this.ws) {
            try { this.ws.close(); } catch {}
            this.ws = null;
        }
        this.isActive = false;
        this.isReady = false;
    }

    sendAudioChunk(base64Audio) {
        if (!this.isActive || !this.ws || this.ws.readyState !== 1) return;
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
        if (!this.isActive || !this.ws || this.ws.readyState !== 1) return;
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
        const setupMsg = {
            setup: {
                model: `models/${this.model}`,
                system_instruction: {
                    parts: [{
                        text: "You are 'Glitch', a witty, lightning-fast AI desktop companion. Reply IMMEDIATELY in ONE short, punchy sentence — never ramble. Default Vision is OFF; if asked to look at the screen while off, quickly tell the user to tap the Eye icon. When executing commands (open_url, google_search, launch_app, type_text, write_note, create_project, file_action, run_shell), call tools immediately in parallel without waiting."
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
                // Low-latency VAD for spontaneous replies without waiting for long pauses
                realtime_input_config: {
                    automatic_activity_detection: {
                        disabled: false,
                        start_of_speech_sensitivity: 'START_SENSITIVITY_HIGH',
                        end_of_speech_sensitivity: 'END_SENSITIVITY_HIGH',
                        prefix_padding_ms: 60,
                        silence_duration_ms: 150
                    }
                },
                tools: [{
                    function_declarations: [
                        {
                            name: 'open_url',
                            description: 'Open a website URL in the default browser immediately.',
                            parameters: {
                                type: 'OBJECT',
                                properties: {
                                    url: { type: 'STRING', description: 'The URL to open (e.g. youtube.com)' }
                                },
                                required: ['url']
                            }
                        },
                        {
                            name: 'google_search',
                            description: 'Search Google for a query immediately.',
                            parameters: {
                                type: 'OBJECT',
                                properties: {
                                    query: { type: 'STRING', description: 'The search query' }
                                },
                                required: ['query']
                            }
                        },
                        {
                            name: 'launch_app',
                            description: 'Launch a desktop application (chrome, edge, notepad, calculator, vscode, terminal, explorer, spotify).',
                            parameters: {
                                type: 'OBJECT',
                                properties: {
                                    appName: { type: 'STRING', description: 'Name of the app to launch' }
                                },
                                required: ['appName']
                            }
                        },
                        {
                            name: 'type_text',
                            description: 'Type text on the keyboard immediately.',
                            parameters: {
                                type: 'OBJECT',
                                properties: {
                                    text: { type: 'STRING', description: 'The text to type' }
                                },
                                required: ['text']
                            }
                        },
                        {
                            name: 'write_note',
                            description: 'Opens Notepad and writes the provided text into it.',
                            parameters: {
                                type: 'OBJECT',
                                properties: {
                                    text: { type: 'STRING', description: 'The text to write in the note' }
                                },
                                required: ['text']
                            }
                        },
                        {
                            name: 'create_project',
                            description: 'Scaffold a new coding project folder with README, open it in VS Code, and trigger IDE AI.',
                            parameters: {
                                type: 'OBJECT',
                                properties: {
                                    name: { type: 'STRING', description: 'Project folder name' },
                                    description: { type: 'STRING', description: 'Project requirements' },
                                    projectType: { type: 'STRING', description: 'Optional type: website, nextjs, api, python, vue, electron, mobile, generic' }
                                },
                                required: ['name', 'description']
                            }
                        },
                        {
                            name: 'file_action',
                            description: 'Read or write a file on disk.',
                            parameters: {
                                type: 'OBJECT',
                                properties: {
                                    operation: { type: 'STRING', description: 'read or write' },
                                    path: { type: 'STRING', description: 'Target file path' },
                                    content: { type: 'STRING', description: 'Content when writing' }
                                },
                                required: ['operation', 'path']
                            }
                        },
                        {
                            name: 'run_shell',
                            description: 'Run a terminal command (e.g. npm, git, code).',
                            parameters: {
                                type: 'OBJECT',
                                properties: {
                                    command: { type: 'STRING', description: 'Shell command to execute' },
                                    cwd: { type: 'STRING', description: 'Optional working directory' }
                                },
                                required: ['command']
                            }
                        }
                    ]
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
                this.emit('ready');
                return;
            }

            if (response.error) {
                console.error('[GeminiLive] Server error:', JSON.stringify(response.error));
                this.emit('error', response.error.message || 'Live API error');
                return;
            }

            if (response.toolCall) {
                await this._handleToolCall(response.toolCall);
            }

            if (response.serverContent) {
                if (response.serverContent.interrupted) {
                    this.emit('interrupted');
                }
                const parts = response.serverContent.modelTurn?.parts || [];
                for (const part of parts) {
                    if (part.inlineData && part.inlineData.mimeType?.startsWith('audio/')) {
                        this.emit('audio', part.inlineData.data);
                    }
                }
            }
        } catch (e) {
            console.error('[GeminiLive] Error parsing message:', e);
        }
    }

    async _executeTool(call) {
        try {
            if (call.name === 'open_url') {
                const output = await this.actionHandler({ type: 'open', url: call.args.url });
                return { output: output || `Opened ${call.args.url}` };
            }
            if (call.name === 'google_search') {
                const output = await this.actionHandler({ type: 'search', query: call.args.query });
                return { output: output || `Searched ${call.args.query}` };
            }
            if (call.name === 'launch_app') {
                const output = await this.actionHandler({ type: 'app', app: call.args.appName });
                return { output: output || `Launched ${call.args.appName}` };
            }
            if (call.name === 'type_text') {
                const output = await this.actionHandler({ type: 'type', text: call.args.text });
                return { output: output || 'Typed text' };
            }
            if (call.name === 'write_note') {
                // Launch Notepad immediately and paste asynchronously without blocking Live reply
                await this.actionHandler({ type: 'app', app: 'notepad' });
                setTimeout(() => {
                    this.actionHandler({ type: 'paste', text: call.args.text }).catch(() => {});
                }, 1200);
                return { output: 'Opening Notepad and writing your note.' };
            }
            if (call.name === 'create_project') {
                const output = await this.actionHandler({
                    type: 'project',
                    name: call.args.name,
                    description: call.args.description || '',
                    projectType: call.args.projectType || null
                });
                return typeof output === 'object' ? output : { output: output || `Created ${call.args.name}` };
            }
            if (call.name === 'file_action') {
                const output = await this.actionHandler({
                    type: 'file',
                    operation: call.args.operation,
                    path: call.args.path,
                    content: call.args.content
                });
                return { output: output || `File ${call.args.operation} done` };
            }
            if (call.name === 'run_shell') {
                const output = await this.actionHandler({
                    type: 'shell',
                    command: call.args.command,
                    cwd: call.args.cwd
                });
                return { output: output || `Ran ${call.args.command}` };
            }
            return { error: `Unknown tool: ${call.name}` };
        } catch (e) {
            return { error: e.message };
        }
    }

    async _handleToolCall(toolCall) {
        const functionCalls = toolCall.functionCalls;
        if (!functionCalls || functionCalls.length === 0) return;

        // Execute all requested tool calls concurrently for split-second response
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
