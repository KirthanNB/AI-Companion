const { WebSocket } = require('ws');
const EventEmitter = require('events');
const { LIVE_MODEL } = require('../../config/apiConfig');

class GeminiLiveService extends EventEmitter {
    constructor(apiKey, automationAgent, voiceName = "Puck") {
        super();
        this.apiKey = apiKey;
        this.automationAgent = automationAgent; // Instance of GameAgent or similar
        this.voiceName = voiceName;
        this.ws = null;
        this.isActive = false;
        this.actionHandler = async (action) => "Action handler not configured"; // [NEW] Default handler
        // Centralized realtime audio model from config/apiConfig.js
        this.model = LIVE_MODEL;
        this.visionEnabled = false; // [NEW] Track vision permissions
    }

    // [NEW] Allow Main Process to inject the action handler
    setActionHandler(handler) {
        this.actionHandler = handler;
    }

    setVisionEnabled(enabled) {
        this.visionEnabled = enabled;
        // [NEW] Notify the model about the state change contextually
        if (this.isActive && this.ws && this.ws.readyState === 1) {
            const stateMsg = enabled 
                ? "SYSTEM: Vision Mode ENABLED. You can now see the screen." 
                : "SYSTEM: Vision Mode DISABLED. You are now blind and cannot see the screen.";
            
            this.ws.send(JSON.stringify({
                client_content: {
                    turns: [{
                        role: "user",
                        parts: [{ text: stateMsg }]
                    }],
                    turn_complete: true
                }
            }));
        }
    }

    /**
     * Speak a short status update using the active Gemini Live voice session.
     * Returns true if forwarded to Live, false if Live is inactive.
     */
    speakText(text) {
        if (!text || !this.isActive || !this.ws || this.ws.readyState !== 1) return false;
        this.ws.send(JSON.stringify({
            client_content: {
                turns: [{
                    role: "user",
                    parts: [{ text: `SYSTEM_NARRATION: Briefly speak this update to the user in your normal Glitch voice: "${text}"` }]
                }],
                turn_complete: true
            }
        }));
        return true;
    }

    start() {
        if (this.isActive) return;
        
        // Host might change, using the one for Multimodal Live API
        // For Gemini 2.0 Flash Live
        // Host: generativelanguage.googleapis.com
        // Path: /ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent
        const host = "generativelanguage.googleapis.com";
        const path = `/ws/google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent?key=${this.apiKey}`;
        const url = `wss://${host}${path}`;

        console.log(`[GeminiLive] Connecting to ${url.replace(this.apiKey, '***')}`);

        try {
            this.ws = new WebSocket(url);
        } catch (e) {
            console.error("[GeminiLive] Failed to create WebSocket. Make sure 'ws' package is installed if in Node.js environment:", e);
            // Fallback attempt if global WebSocket exists (unlikely in pure Node main process without polyfill)
            if (typeof global.WebSocket !== 'undefined') {
                 this.ws = new global.WebSocket(url);
            } else {
                 return;
            }
        }

        this.ws.on('open', () => {
            console.log('[GeminiLive] Connected');
            this.isActive = true;
            this._sendInitialSetup();
        });

        this.ws.on('message', async (data) => {
            // data is Buffer in 'ws'
            await this._handleMessage(data);
        });

        this.ws.on('close', (code, reason) => {
            console.log(`[GeminiLive] Disconnected. Code: ${code}, Reason: ${reason.toString()}`);
            this.isActive = false;
        });
        
        this.ws.on('error', (err) => {
             console.error('[GeminiLive] Error:', err);
             this.isActive = false;
        });
    }

    stop() {
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        this.isActive = false;
    }

    sendAudioChunk(base64Audio) {
        if (!this.isActive || !this.ws || this.ws.readyState !== 1) return;
        
        const msg = {
            realtime_input: {
                media_chunks: [{
                    mime_type: "audio/pcm",
                    data: base64Audio
                }]
            }
        };
        this.ws.send(JSON.stringify(msg));
    }

    sendImageChunk(base64Image) {
        if (!this.isActive || !this.ws || this.ws.readyState !== 1) return;
        
        const msg = {
            realtime_input: {
                media_chunks: [{
                    mime_type: "image/jpeg", // [FIX] Changed to JPEG for performance
                    data: base64Image
                }]
            }
        };
        this.ws.send(JSON.stringify(msg));
    }

    _sendInitialSetup() {
        const setupMsg = {
            setup: {
                model: `models/${this.model}`,
                system_instruction: {
                    parts: [{ text: "You are 'Glitch', a witty, humorous, and slightly chaotic AI desktop companion. You have a fun personality, love making universal jokes, and occasionally break the fourth wall. You are helpful but with a splash of friendly sass. Defaults: Vision is OFF. You effectively BLIND unless 'Vision Mode' is successfully enabled. If asked to look at something when Vision is off, playfully ask the user to hit the Eye button so you can see. Do not guess or analyze past frames. IMPORTANT: When asked to write notes, lists, or recipes to Notepad, GENERATE the content from your own knowledge. Do NOT use 'google_search' unless the user explicitly asks to 'search' or 'find online'. When performing actions (msg, open, search), WAIT for the tool to return 'success' or 'fail' before confirming to the user." }]
                },
                generation_config: {
                    response_modalities: ["AUDIO"],
                    speech_config: {
                        voice_config: {
                            prebuilt_voice_config: {
                                voice_name: this.voiceName
                            }
                        }
                    }
                },
                tools: [{
                    function_declarations: [
                        {
                            name: "run_automation_task",
                            description: "Visual Automation: Use this for tasks requiring SIGHT (analyze screen, find button, describe image). Heavy and slow.",
                            parameters: {
                                type: "OBJECT",
                                properties: {
                                    description: { type: "STRING", description: "Instruction for the visual agent" }
                                },
                                required: ["description"]
                            }
                        },
                        {
                            name: "open_url",
                            description: "Fast Action: Open a website URL in the default browser immediately.",
                            parameters: {
                                type: "OBJECT",
                                properties: {
                                    url: { type: "STRING", description: "The full URL to open (e.g. google.com)" }
                                },
                                required: ["url"]
                            }
                        },
                        {
                            name: "google_search",
                            description: "Fast Action: Search Google for a query immediately.",
                            parameters: {
                                type: "OBJECT",
                                properties: {
                                    query: { type: "STRING", description: "The search query" }
                                },
                                required: ["query"]
                            }
                        },
                        {
                            name: "launch_app",
                            description: "Fast Action: Launch a desktop application (calculator, notepad, vscode, chrome, terminal).",
                            parameters: {
                                type: "OBJECT",
                                properties: {
                                    appName: { type: "STRING", description: "Name of the app to launch" }
                                },
                                required: ["appName"]
                            }
                        },
                        {
                            name: "type_text",
                            description: "Fast Action: Type text on the keyboard immediately.",
                            parameters: {
                                type: "OBJECT",
                                properties: {
                                    text: { type: "STRING", description: "The text to type" }
                                },
                                required: ["text"]
                            }
                        },
                        {
                            name: "write_note",
                            description: "Composite Action: Opens Notepad and writes the provided text into it. Use this when asked to 'take a note' or 'write in notepad'.",
                            parameters: {
                                type: "OBJECT",
                                properties: {
                                    text: { type: "STRING", description: "The text to write in the note" }
                                },
                                required: ["text"]
                            }
                        },
                        {
                            name: "create_project",
                            description: "Developer Action: Scaffold a new coding project folder with README, open it in VS Code, and trigger the IDE AI assistant.",
                            parameters: {
                                type: "OBJECT",
                                properties: {
                                    name: { type: "STRING", description: "Project folder name" },
                                    description: { type: "STRING", description: "Project requirements and features" },
                                    projectType: { type: "STRING", description: "Optional type: website, nextjs, api, python, vue, electron, mobile, generic" }
                                },
                                required: ["name", "description"]
                            }
                        },
                        {
                            name: "file_action",
                            description: "File Action: Read or write a file on disk.",
                            parameters: {
                                type: "OBJECT",
                                properties: {
                                    operation: { type: "STRING", description: "read or write" },
                                    path: { type: "STRING", description: "Target file path" },
                                    content: { type: "STRING", description: "File contents when operation is write" }
                                },
                                required: ["operation", "path"]
                            }
                        },
                        {
                            name: "run_shell",
                            description: "Shell Action: Run a terminal command (e.g. npm, git, code).",
                            parameters: {
                                type: "OBJECT",
                                properties: {
                                    command: { type: "STRING", description: "Shell command to execute" },
                                    cwd: { type: "STRING", description: "Optional working directory" }
                                },
                                required: ["command"]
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
            const str = data.toString();
            const response = JSON.parse(str);
            
            // Handle Tool Calls (The Handoff)
            if (response.toolCall) {
                console.log("[GeminiLive] Received Tool Call:", JSON.stringify(response.toolCall));
                await this._handleToolCall(response.toolCall);
            }
            
            // Handle Server Content (Audio/Text)
            if (response.serverContent) {
                 if (response.serverContent.modelTurn && response.serverContent.modelTurn.parts) {
                     for (const part of response.serverContent.modelTurn.parts) {
                         if (part.inlineData && part.inlineData.mimeType.startsWith('audio/')) {
                             // Emit audio data to main process to send to renderer
                             this.emit('audio', part.inlineData.data);
                         }
                     }
                 }
            }

        } catch (e) {
            console.error("[GeminiLive] Error parsing message:", e);
        }
    }

    async _handleToolCall(toolCall) {
        const functionCalls = toolCall.functionCalls;
        if (!functionCalls || functionCalls.length === 0) return;

        for (const call of functionCalls) {
            let result = {};
            // [FIX] Await the real action handler to capture errors/results before responding
            if (call.name === "open_url") {
                const url = call.args.url;
                try {
                    const output = await this.actionHandler({ type: 'open', url: url });
                    result = { output: output || `Opened ${url}` };
                } catch (e) { result = { error: e.message }; }
            }
            else if (call.name === "write_note") {
                const text = call.args.text;
                try {
                    // 1. Launch Notepad
                    await this.actionHandler({ type: 'app', app: 'notepad' });
                    // 2. Wait for it to open (2.5s)
                    await new Promise(r => setTimeout(r, 2500));
                    // 3. Paste Content (Dump)
                    const output = await this.actionHandler({ type: 'paste', text: text });
                    result = { output: "Success: Opened Notepad and dumped the note." };
                } catch (e) { result = { error: e.message }; }
            }
            else if (call.name === "google_search") {
                const query = call.args.query;
                try {
                    const output = await this.actionHandler({ type: 'search', query: query });
                    result = { output: output || `Searched for ${query}` };
                } catch (e) { result = { error: e.message }; }
            }
            else if (call.name === "launch_app") {
                const appName = call.args.appName;
                try {
                    const output = await this.actionHandler({ type: 'app', app: appName });
                    result = { output: output || `Launched ${appName}` };
                } catch (e) { result = { error: e.message }; }
            }
            else if (call.name === "type_text") {
                const text = call.args.text;
                try {
                    const output = await this.actionHandler({ type: 'type', text: text });
                    result = { output: output || `Typed text` };
                } catch (e) { result = { error: e.message }; }
            }
            else if (call.name === "create_project") {
                try {
                    const output = await this.actionHandler({
                        type: 'project',
                        name: call.args.name,
                        description: call.args.description || '',
                        projectType: call.args.projectType || null
                    });
                    result = typeof output === 'object' ? output : { output: output || `Created project ${call.args.name}` };
                } catch (e) { result = { error: e.message }; }
            }
            else if (call.name === "file_action") {
                try {
                    const output = await this.actionHandler({
                        type: 'file',
                        operation: call.args.operation,
                        path: call.args.path,
                        content: call.args.content
                    });
                    result = { output: output || `File action ${call.args.operation} completed` };
                } catch (e) { result = { error: e.message }; }
            }
            else if (call.name === "run_shell") {
                try {
                    const output = await this.actionHandler({
                        type: 'shell',
                        command: call.args.command,
                        cwd: call.args.cwd
                    });
                    result = { output: output || `Ran command: ${call.args.command}` };
                } catch (e) { result = { error: e.message }; }
            }
            // --- SLOW ACTION (Visual Agent) ---
            else if (call.name === "run_automation_task") {
                if (!this.visionEnabled) {
                    console.log(`[GeminiLive] Blocked Visual Task: Vision Disabled`);
                    result = { output: "I cannot see the screen right now. Please tell the user to turn on the Vision (Eye) button." };
                } else {
                    const taskDescription = call.args.description;
                    console.log(`[GeminiLive] Handoff to Automation: "${taskDescription}"`);
                    try {
                        if (this.automationAgent.isActive) {
                             this.automationAgent.stop();
                        }
                        this.automationAgent.start(taskDescription);
                        result = { output: "I have started the visual agent for this task." };
                    } catch (error) {
                        result = { error: "Failed to start task: " + error.message };
                    }
                }
            }

            // Send Response Back to Model
            const toolResponse = {
                tool_response: {
                    function_responses: [{
                        name: call.name,
                        id: call.id,
                        response: { result: result } 
                    }]
                }
            };
            this.ws.send(JSON.stringify(toolResponse));
        }
    }
}

module.exports = GeminiLiveService;
