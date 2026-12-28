const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');

const apiConfig = require('../config/apiConfig');
const { isAllowedPath, isSensitivePath, handleFileAction } = require('../src/tools/files');
const { isDangerousCommand, truncateOutput, handleShellAction } = require('../src/tools/shell');
const EnhancedAutomationService = require('../src/services/EnhancedAutomationService');
const { getTool } = require('../src/core/ToolRegistry');
const { getGeminiDeclarations, isBackgroundTool, requiresConfirmation } = require('../src/core/ToolRegistry');
const AutomationRunner = require('../src/core/AutomationRunner');
const { MemoryService, cosineSimilarity } = require('../src/core/MemoryService');
const { buildMemoryContext } = require('../src/core/ContextBuilder');
const GeminiLiveService = require('../src/services/GeminiLiveService');
const fs = require('node:fs');

test('apiConfig exposes Gemini Live brain, optional task models, and balanced VAD config', () => {
    assert.equal(typeof apiConfig.LIVE_MODEL, 'string');
    assert.equal(apiConfig.LIVE_MODEL, process.env.GEMINI_LIVE_MODEL || 'gemini-live-1');
    assert.equal(apiConfig.TASK_MODEL, process.env.GEMINI_TASK_MODEL || 'gemini-helium');
    assert.deepEqual(apiConfig.TASK_MODEL_PRIORITIES, [
        process.env.GEMINI_TASK_MODEL || 'gemini-helium',
        'gemini-hydrogen',
    ]);
    assert.equal(typeof apiConfig.DEFAULT_VOICE, 'string');
    assert.ok(apiConfig.VAD_CONFIG.silenceDurationMs >= 100);
    assert.equal(apiConfig.DEFAULT_MODEL, undefined);
});

test('files tool blocks sensitive files and outside paths', async () => {
    assert.equal(isSensitivePath(path.join(process.cwd(), '.env')), true);
    assert.equal(isSensitivePath(path.join(process.cwd(), '.env.local')), true);
    assert.equal(isSensitivePath(path.join(os.homedir(), '.ssh', 'id_rsa')), true);

    const envCheck = isAllowedPath(path.join(process.cwd(), '.env'));
    assert.equal(envCheck.allowed, false);

    const readBlocked = await handleFileAction({ operation: 'read', path: path.join(process.cwd(), '.env') });
    assert.match(readBlocked, /^Blocked:/);

    const outsideCheck = isAllowedPath(path.join(os.tmpdir(), 'outside-allowed-root-test.txt'));
    assert.equal(outsideCheck.allowed, false);

    const validCheck = isAllowedPath(path.join(os.homedir(), 'Documents', 'notes.txt'));
    assert.equal(validCheck.allowed, true);
});

test('shell tool blocks destructive commands and truncates large output', async () => {
    assert.equal(isDangerousCommand('rm -rf /'), true);
    assert.equal(isDangerousCommand('del /f /s /q C:\\temp'), true);
    assert.equal(isDangerousCommand('echo hello'), false);

    const blocked = await handleShellAction({ command: 'rm -rf ./something' });
    assert.match(blocked, /^Blocked potentially destructive command:/);

    const longStr = 'a'.repeat(5000);
    const truncated = truncateOutput(longStr);
    assert.ok(truncated.length < longStr.length);
    assert.ok(truncated.endsWith('[truncated]'));

    const ok = await handleShellAction({ command: 'node -e "console.log(42)"', confirmed: true });
    assert.equal(ok, '42');
});

test('EnhancedAutomationService maps hotkey names to nut-js Key enum values', () => {
    const auto = new EnhancedAutomationService();
    assert.equal(typeof auto.mapKey('w'), 'number');
    assert.equal(typeof auto.mapKey('t'), 'number');
    assert.equal(typeof auto.mapKey('f'), 'number');
    assert.equal(typeof auto.mapKey('v'), 'number');
    assert.equal(typeof auto.mapKey('f4'), 'number');
    assert.equal(typeof auto.mapKey('ctrl'), 'number');
    assert.throws(() => auto.mapKey('nonexistent_key_xyz'), /Unsupported key name/);
});

test('ToolRegistry exposes semantic UIA, fluent GUI, and general GoalAgent tools (no hardcoded app recipes)', () => {
    for (const name of ['ui_list', 'ui_click', 'ui_fill', 'press_key', 'click_at', 'drag_and_drop', 'scroll', 'focus_window', 'execute_goal', 'respond_to_goal', 'stop_goal']) {
        assert.ok(getTool(name), `Missing tool: ${name}`);
    }
    assert.equal(getTool('whatsapp_draft'), null);
    assert.equal(getTool('whatsapp_send'), null);
});

test('GoalAgent runs batched Observe -> Think -> ask_user -> respond -> Act -> done loop', async () => {
    const GoalAgent = require('../src/core/GoalAgent');
    const decisions = [
        {
            reasoning: 'Open app, draft message, and ask user in one batch',
            actions: [
                { type: 'launch_app', app: 'whatsapp' },
                { type: 'type', text: 'Are you free?' },
                { type: 'ask_user', question: 'Send message?' }
            ]
        },
        {
            reasoning: 'User approved; send and finish',
            actions: [
                { type: 'pressKey', key: 'enter' },
                { type: 'done', summary: 'Message sent' }
            ]
        }
    ];
    let idx = 0;
    const executed = [];
    const agent = new GoalAgent({
        apiKey: 'test-key',
        observe: async () => ({ screenBase64: null, activeWindow: 'Test', openWindows: ['Test'], elements: [] }),
        executeAction: async (action) => {
            executed.push(action.type);
            return 'ok';
        },
        logger: () => {}
    });
    agent._think = async () => decisions[idx++];

    const asked = new Promise((resolve) => agent.once('ask-user', resolve));
    const completed = new Promise((resolve) => agent.once('completed', resolve));

    agent.start('Send a message after asking me');
    const q = await asked;
    assert.equal(q.question, 'Send message?');
    assert.equal(agent.getStatus().waitingForUser, true);

    agent.respond('yes, send it');
    const done = await completed;
    assert.equal(done.summary, 'Message sent');
    assert.equal(done.steps, 2);
    assert.deepEqual(executed, ['launch_app', 'type', 'pressKey']);
});

test('ToolRegistry classifies sync vs background and safety flags', () => {
    const declarations = getGeminiDeclarations();
    assert.ok(declarations.length >= 10);
    assert.equal(isBackgroundTool('open_url'), false);
    assert.equal(isBackgroundTool('run_shell'), true);
    assert.equal(isBackgroundTool('browser_task'), true);
    assert.equal(requiresConfirmation('run_shell'), true);
    assert.equal(requiresConfirmation('file_action'), true);
    assert.equal(requiresConfirmation('google_search'), false);
    assert.equal(requiresConfirmation('capture_screen'), false);
    assert.equal(requiresConfirmation('request_screen_share'), true);
});

test('AutomationRunner runs tasks asynchronously and emits completion', async () => {
    const runner = new AutomationRunner();
    const completedPromise = new Promise((resolve) => runner.once('task-completed', resolve));

    const queued = runner.enqueue({
        name: 'demo_task',
        label: 'Demo background work',
        run: async () => 'done-ok'
    });

    assert.equal(queued.status, 'queued');
    const done = await completedPromise;
    assert.equal(done.id, queued.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.result, 'done-ok');
    assert.equal(runner.listTasks().length, 1);
});

test('MemoryService and ContextBuilder store profile and search memories offline', async () => {
    const tmpFile = path.join(os.tmpdir(), `ai-companion-mem-test-${Date.now()}.json`);
    try {
        const mem = new MemoryService({ filePath: tmpFile, apiKey: null });
        await mem.addMemory({ key: 'name', text: 'Rohith' });
        await mem.addMemory({ text: 'Main project is Glitch Desktop Companion in Electron' });
        await mem.addMemory({ text: 'Prefers concise answers and dark mode UI' });

        // Duplicate should deduplicate
        const dup = await mem.addMemory({ text: 'Prefers concise answers and dark mode UI' });
        assert.equal(dup.deduplicated, true);

        const matches = await mem.search('Glitch Electron', { topK: 2 });
        assert.ok(matches.length >= 1);
        assert.match(matches[0].text, /Glitch/);

        assert.equal(Math.round(cosineSimilarity([1, 0], [1, 0]) * 100), 100);
        assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);

        const ctx = await buildMemoryContext(mem, { query: 'Glitch', maxMemories: 2 });
        assert.match(ctx, /name: Rohith/);
        assert.match(ctx, /Glitch Desktop Companion/);
    } finally {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
});

test('GeminiLiveService ignores audio/image chunks before setupComplete (isReady guard)', () => {
    const svc = new GeminiLiveService('fake-key');
    const sent = [];
    svc.isActive = true;
    svc.isReady = false;
    svc.ws = { readyState: 1, send: (msg) => sent.push(msg) };

    svc.sendAudioChunk('AAAA');
    svc.sendImageChunk('BBBB');
    assert.equal(sent.length, 0);

    svc.isReady = true;
    svc.sendAudioChunk('AAAA');
    svc.sendImageChunk('BBBB');
    assert.equal(sent.length, 2);
});
