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
const PermissionService = require('../src/core/PermissionService');
const { AgenticLoop } = require('../src/core/AgenticLoop');
const { formatBrowserElements } = require('../src/services/BrowserAutomationService');
const { formatUIAElements, DesktopUIAService, validateRef, isRefusedProcess, MAX_READBACK_CHARS, READBACK_STEP_MS, buildSnapshotScript, buildPatternActionScript } = require('../src/services/DesktopUIAService');
const { isPasswordManagerTitle, findPasswordManagerWindow } = require('../src/services/ScreenObserver');
const { resolveFolder } = require('../src/core/folderLookup');
const KillSwitch = require('../src/core/KillSwitch');
const { TokenTracker } = require('../src/core/TokenTracker');
const { sanitizeTypedText } = require('../src/core/sanitize');
const fs = require('node:fs');

test('apiConfig exposes Gemini Live brain, optional task models, and balanced VAD config', () => {
    assert.equal(typeof apiConfig.LIVE_MODEL, 'string');
    assert.equal(apiConfig.LIVE_MODEL, process.env.GEMINI_LIVE_MODEL || 'gemini-live-1');
    assert.equal(apiConfig.TASK_MODEL, process.env.GEMINI_TASK_MODEL || 'gemini-4-hydrogen');
    assert.deepEqual(apiConfig.TASK_MODEL_PRIORITIES, [
        process.env.GEMINI_TASK_MODEL || 'gemini-4-hydrogen',
        'gemini-4-helium',
        'gemini-helium',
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

test('ToolRegistry exposes semantic UIA, Freefall agentic tools, and GoalAgent tools (no hardcoded app recipes)', () => {
    for (const name of ['ui_list', 'ui_click', 'ui_fill', 'press_key', 'scroll', 'focus_window', 'open_folder', 'browser_task', 'desktop_ui', 'run_agent_task', 'execute_goal', 'respond_to_goal', 'stop_goal']) {
        assert.ok(getTool(name), `Missing tool: ${name}`);
    }
    // Hardcoded WhatsApp macros & blind coordinate tools removed
    for (const removed of ['whatsapp_draft', 'whatsapp_send', 'click_at', 'drag_and_drop']) {
        assert.equal(getTool(removed), null, `Should have removed macro/coord tool: ${removed}`);
    }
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

test('PermissionService supports allow_once, always_allow, deny, and persistence', async () => {
    const tmpFile = path.join(os.tmpdir(), `ai-companion-perm-test-${Date.now()}.json`);
    try {
        const perm = new PermissionService({ filePath: tmpFile });
        let prompts = 0;

        // allow_once does not persist
        const r1 = await perm.check('screen_share', 'need look', async () => { prompts++; return 'allow_once'; });
        assert.equal(r1, true);
        assert.equal(perm.getPolicy('screen_share'), 'ask');

        // always_allow persists across reloads
        const r2 = await perm.check('screen_share', 'need look', async () => { prompts++; return 'always_allow'; });
        assert.equal(r2, true);
        const reloaded = new PermissionService({ filePath: tmpFile });
        assert.equal(reloaded.getPolicy('screen_share'), 'always_allow');
        const r3 = await reloaded.check('screen_share', 'again', async () => { prompts++; return 'deny'; });
        assert.equal(r3, true);
        assert.equal(prompts, 2);

        // deny persists
        reloaded.setPolicy('send_message', 'deny');
        assert.equal(await reloaded.check('send_message', 'hi', async () => 'allow_once'), false);
    } finally {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
});

test('A11y formatters output compact indexed element trees', () => {
    const web = formatBrowserElements([
        { ref: 'e1', role: 'searchbox', name: 'Search', value: '', disabled: false },
        { ref: 'e2', role: 'button', name: 'Go', value: '', disabled: false }
    ]);
    assert.match(web, /searchbox "Search" \[ref: e1\]/);
    assert.match(web, /button "Go" \[ref: e2\]/);

    const desktop = formatUIAElements([
        { ref: 'w1', role: 'listitem', name: 'Kirthan', value: '', enabled: true },
        { ref: 'w2', role: 'edit', name: 'Type a message', value: 'hi', enabled: true }
    ]);
    assert.match(desktop, /listitem "Kirthan" \[ref: w1\]/);
    assert.match(desktop, /edit "Type a message" \[value: "hi"\] \[ref: w2\]/);
});

test('AgenticLoop observes, acts on refs, verifies, escalates to screen share, and respects double-Esc pause', async () => {
    const actions = [];
    let step = 0;
    const fakeBrowser = {
        snapshot: async () => ({
            url: 'https://youtube.com',
            title: 'YouTube',
            needsVisionFallback: false,
            tree: '- searchbox "Search" [ref: e1]\n- link "Lo-fi" [ref: e2]'
        }),
        fillRef: async (ref, text) => { actions.push(`fill:${ref}:${text}`); return 'ok'; },
        clickRef: async (ref) => { actions.push(`click:${ref}`); return 'ok'; },
        pressKey: async () => 'ok',
        run: async () => 'ok'
    };

    const loop = new AgenticLoop({
        browserService: fakeBrowser,
        callModel: async () => {
            step++;
            if (step === 1) return { action: 'fill_ref', ref: 'e1', text: 'lo-fi', pressEnter: true };
            if (step === 2) return { action: 'click_ref', ref: 'e2' };
            return { action: 'done', summary: 'Playing Lo-fi video.' };
        }
    });

    const done = await loop.run({ goal: 'Play lo-fi on YouTube', mode: 'browser' });
    assert.equal(done.status, 'completed');
    assert.deepEqual(actions, ['fill:e1:lo-fi', 'click:e2']);

    // Escalates cleanly when Accessibility tree is missing
    const fallbackLoop = new AgenticLoop({
        desktopUIAService: {
            snapshot: async () => ({ needsVisionFallback: true, reason: 'No UIA tree' })
        }
    });
    const escalated = await fallbackLoop.run({ goal: 'Click canvas', mode: 'desktop' });
    assert.equal(escalated.status, 'needs_screen_share');

    // Stops immediately when double-Escape pause triggers
    const pauseLoop = new AgenticLoop({
        browserService: fakeBrowser,
        callModel: async () => {
            pauseLoop.pause('Paused by Esc×2');
            return { action: 'click_ref', ref: 'e2' };
        }
    });
    const paused = await pauseLoop.run({ goal: 'Pause test', mode: 'browser' });
    assert.equal(paused.status, 'paused');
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

test('sanitizeTypedText strips leaked Gemini thought and control tokens', () => {
    const dirty = 'Hey<ctrl94>thought\nLooking at screenshot, Kirthan is selected.<ctrl95> I am Glitch.';
    assert.equal(sanitizeTypedText(dirty), 'Hey I am Glitch.');
    assert.equal(sanitizeTypedText('Normal message!'), 'Normal message!');
});

test('DesktopUIAService invalidates stale refs cleanly', async () => {
    const uia = new DesktopUIAService();
    uia.refMap.set('w11', { ref: 'w11', role: 'listitem', name: 'old.pdf', x: 10, y: 10 });
    assert.ok(uia.getElement('w11'));
    uia.invalidate();
    assert.equal(uia.getElement('w11'), null);
    await assert.rejects(() => uia.clickRef('w11'), /stale/);
});

test('validateRef rejects non-string and object refs safely', () => {
    assert.equal(validateRef('w6').ok, true);
    assert.equal(validateRef('[object Object]').ok, false);
    assert.equal(validateRef({}).ok, false);
    assert.equal(validateRef(null).ok, false);
});

test('DesktopUIAService enforces IsPassword guard and Freefall-style readback', async () => {
    const uia = new DesktopUIAService({
        execScript: async () => JSON.stringify({ ok: true, status: 'verified', method: 'ValuePattern', readback: 'hello' })
    });
    uia.boundTarget = { pid: 1234, hwnd: 555, createdAt: '2026-01-01T00:00:00Z' };
    uia.refMap.set('w1', { ref: 'w1', role: 'edit', name: 'Password', isPassword: true, x: 10, y: 10 });
    await assert.rejects(() => uia.fillRef('w1', 'secret'), /password/i);

    uia.refMap.set('w2', { ref: 'w2', role: 'edit', name: 'Search', isPassword: false, x: 20, y: 20 });
    const res = await uia.fillRef('w2', 'hello');
    assert.match(res, /ValuePattern \[verified\]/);
    assert.equal(uia.getElement('w2'), null); // invalidated after fill
});

test('AgenticLoop serializes concurrent tasks so two desktop runs never collide', async () => {
    const order = [];
    const loop = new AgenticLoop({
        desktopUIAService: {
            snapshot: async () => ({
                windowTitle: 'Chrome',
                needsVisionFallback: false,
                tree: '- button "Ok" [ref: w1]'
            })
        },
        callModel: async ({ prompt }) => {
            const tag = prompt.includes('FIRST') ? 'first' : 'second';
            order.push(`start:${tag}`);
            await new Promise((r) => setTimeout(r, tag === 'first' ? 40 : 5));
            order.push(`end:${tag}`);
            return { action: 'done', summary: tag };
        }
    });

    await Promise.all([
        loop.run({ goal: 'FIRST', mode: 'desktop' }),
        loop.run({ goal: 'SECOND', mode: 'desktop' })
    ]);
    assert.deepEqual(order, ['start:first', 'end:first', 'start:second', 'end:second']);
});

test('Freefall safety guards: refused shared frames and password-manager detection', () => {
    assert.equal(isRefusedProcess('ApplicationFrameHost'), true);
    assert.equal(isRefusedProcess('WindowsTerminal'), true);
    assert.equal(isRefusedProcess('chrome'), false);

    assert.equal(isPasswordManagerTitle('Bitwarden - Vault'), true);
    assert.equal(isPasswordManagerTitle('1Password 8'), true);
    assert.equal(isPasswordManagerTitle('Credential Manager'), true);
    assert.equal(isPasswordManagerTitle('YouTube - Google Chrome'), false);
});

test('folderLookup resolves custom folders case-insensitively and switch_tab is registered', () => {
    const tmpRoot = path.join(os.tmpdir(), `ai-companion-folder-test-${Date.now()}`);
    const targetDir = path.join(tmpRoot, 'Rohith');
    fs.mkdirSync(targetDir, { recursive: true });
    try {
        assert.equal(resolveFolder('rohith', { searchRoots: [tmpRoot] }), targetDir);
        assert.equal(resolveFolder('rohit', { searchRoots: [tmpRoot] }), targetDir);
        assert.ok(getTool('switch_tab'), 'Missing switch_tab tool');
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('KillSwitch handles double-Esc timing, human input override, and reset', () => {
    const ks = new KillSwitch({ windowMs: 1000 });
    assert.equal(ks.onEscape(1000), false);
    assert.equal(ks.stopped, false);
    assert.equal(ks.onEscape(1800), true);
    assert.equal(ks.stopped, true);
    assert.match(ks.reason, /Esc/);

    ks.reset();
    assert.equal(ks.stopped, false);
    assert.equal(ks.onEscape(1000), false);
    assert.equal(ks.onEscape(2500), false); // outside 1s window
    assert.equal(ks.stopped, false);

    assert.equal(ks.onHumanInput('mouse'), true);
    assert.equal(ks.stopped, true);
    assert.match(ks.reason, /mouse/);
});

test('TokenTracker aggregates totals per model and resets cleanly', () => {
    const tt = new TokenTracker();
    tt.record('gemini-helium', 400);
    tt.record('gemini-helium', 250);
    tt.record('gemini-4-hydrogen', 150);
    const s = tt.getSummary();
    assert.equal(s.totalTokens, 800);
    assert.equal(s.totalCalls, 3);
    assert.equal(s.byModel['gemini-helium'], 650);
    assert.equal(s.byModel['gemini-4-hydrogen'], 150);
    tt.reset();
    assert.equal(tt.getSummary().totalTokens, 0);
});

test('DesktopUIAService supports DRY_RUN preview mode and findPasswordManagerWindow', async () => {
    const uia = new DesktopUIAService({ dryRun: true });
    uia.refMap.set('w3', { ref: 'w3', role: 'button', name: 'Send', isPassword: false, x: 50, y: 50 });
    const clickRes = await uia.clickRef('w3');
    assert.match(clickRes, /^\[DRY-RUN\] Would click/);

    uia.refMap.set('w4', { ref: 'w4', role: 'edit', name: 'Message', isPassword: false, x: 50, y: 50 });
    const fillRes = await uia.fillRef('w4', 'hello');
    assert.match(fillRes, /^\[DRY-RUN\] Would fill/);

    assert.equal(findPasswordManagerWindow([{ name: 'Chrome' }, { name: 'Bitwarden Vault' }]), 'Bitwarden Vault');
    assert.equal(findPasswordManagerWindow([{ name: 'Chrome' }, { name: 'Notepad' }]), null);
});

test('DesktopUIAService includes CacheRequest, rich metadata, 25ms polling readback, and PostMessage fallback', () => {
    const snapScript = buildSnapshotScript('Chrome', 80);
    assert.match(snapScript, /CacheRequest/);
    assert.match(snapScript, /AutomationIdProperty/);
    assert.match(snapScript, /HelpTextProperty/);
    assert.match(snapScript, /HasKeyboardFocusProperty/);
    assert.match(snapScript, /SplitButton/);
    assert.match(snapScript, /DataItem/);

    const actScript = buildPatternActionScript({ hwnd: 123, pid: 1, createdAt: '', role: 'button', name: 'OK', x: 10, y: 10, mode: 'click' });
    assert.match(actScript, /PostMessage/);
    assert.equal(READBACK_STEP_MS, 25);
    assert.equal(MAX_READBACK_CHARS, 65536);

    const formatted = formatUIAElements([
        { ref: 'w1', role: 'button', name: '', automationId: 'btnSubmit', helpText: 'Submit form', hasFocus: true, isModal: true, enabled: true }
    ]);
    assert.match(formatted, /\[id: btnSubmit\]/);
    assert.match(formatted, /\[help: "Submit form"\]/);
    assert.match(formatted, /\[focused\]/);
    assert.match(formatted, /\[modal\]/);
});

test('DesktopUIAService clickByName matches automationId as well as visible name', async () => {
    const uia = new DesktopUIAService({ dryRun: true });
    uia.snapshot = async () => {
        uia.refMap.set('w5', { ref: 'w5', role: 'button', name: '', automationId: 'submitBtn', isPassword: false, x: 10, y: 10 });
        return {
            windowTitle: 'Form',
            elements: [uia.refMap.get('w5')],
            needsVisionFallback: false
        };
    };
    const res = await uia.clickByName('submitBtn');
    assert.match(res, /\[DRY-RUN\] Would click button/);
});

test('Voice never blocks on UI/PowerShell tools and GoalAgent uses UIA-tree-first without gemini-2.5-flash', () => {
    for (const tool of ['open_folder', 'switch_tab', 'ui_list', 'ui_click', 'ui_fill', 'desktop_ui']) {
        assert.equal(isBackgroundTool(tool), true, `${tool} should run in background so voice never blocks`);
    }

    const GoalAgent = require('../src/core/GoalAgent');
    const agent = new GoalAgent({ apiKey: 'fake' });
    assert.equal(agent.models.includes('gemini-2.5-flash'), false, 'Should not fall back to gemini-2.5-flash');

    // UIA-tree-first: skips screenshot when >= 3 controls exist
    assert.equal(agent._shouldAttachScreenshot({
        screenBase64: 'AAA',
        elements: [{ name: 'A' }, { name: 'B' }, { name: 'C' }]
    }), false);
    // Attaches screenshot when tree is empty/sparse
    assert.equal(agent._shouldAttachScreenshot({ screenBase64: 'AAA', elements: [{ name: 'OnlyOne' }] }), true);
    // Attaches screenshot after a failed step
    agent.history.push({ step: 1, result: 'did nothing' });
    assert.equal(agent._shouldAttachScreenshot({
        screenBase64: 'AAA',
        elements: [{ name: 'A' }, { name: 'B' }, { name: 'C' }]
    }), true);

    // Duplicate start() for same in-flight goal should NOT kill the running goal
    agent.active = true;
    agent.goal = 'Play lo-fi on YouTube';
    const dupRes = agent.start('play lo-fi on youtube');
    assert.equal(dupRes.alreadyRunning, true);
    assert.equal(agent.active, true);
    agent.stop();

    // browser_task stays in ToolRegistry but is hidden from Gemini declarations when USE_PLAYWRIGHT_CDP=false
    const declNames = getGeminiDeclarations().map((d) => d.name);
    assert.equal(declNames.includes('browser_task'), false);
});
