// src/main.js - Electron Main Process
const { app, BrowserWindow, ipcMain, shell, dialog, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
// [FIX] Explicit path for production (.env is in app root, main.js is in src/)
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const { MAX_VISION_FILES } = require('../config/apiConfig');

const APP_ICON_PATH = path.join(__dirname, '../build/icon.png');

function pruneVisionFiles(visionDir, maxFiles = MAX_VISION_FILES) {
  try {
    const files = fs.readdirSync(visionDir)
      .filter(f => f.startsWith('voice-vision-') && f.endsWith('.jpg'))
      .map(f => ({
        name: f,
        fullPath: path.join(visionDir, f),
        mtime: fs.statSync(path.join(visionDir, f)).mtimeMs
      }))
      .sort((a, b) => b.mtime - a.mtime);

    for (const file of files.slice(maxFiles)) {
      fs.unlinkSync(file.fullPath);
    }
  } catch (err) {
    console.warn('Failed to prune old vision files:', err.message);
  }
}

// [FIX] Separate Dev/Prod User Data to avoid Cache Locks and Conflicts
if (!app.isPackaged) {
  const userDataPath = app.getPath('userData');
  app.setPath('userData', userDataPath + '-dev');
  console.log('🚧 Running in Dev Mode: Using separate data folder:', app.getPath('userData'));
}

// Load CredentialService AFTER userData path is set so dev/prod stores stay separate
const CredentialService = require('./services/CredentialService');
const AutomationRunner = require('./core/AutomationRunner');
const { MemoryService } = require('./core/MemoryService');
const { buildMemoryContext } = require('./core/ContextBuilder');
const PermissionService = require('./core/PermissionService');
const { AgenticLoop } = require('./core/AgenticLoop');
const { sanitizeTypedText } = require('./core/sanitize');
const { BrowserAutomationService } = require('./services/BrowserAutomationService');
const { DesktopUIAService } = require('./services/DesktopUIAService');

const memoryService = new MemoryService({
  filePath: path.join(app.getPath('userData'), 'memory.json'),
  apiKey: process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || null
});

const permissionService = new PermissionService({
  filePath: path.join(app.getPath('userData'), 'permissions.json')
});

async function promptUserPermission({ capability, detail }) {
  const { dialog } = require('electron');
  const titles = {
    screen_share: 'Screen Share Request',
    send_message: 'Confirm Message Send',
    form_submit: 'Confirm Form Submit',
    file_write: 'Confirm File Write',
    shell_exec: 'Confirm Shell Command'
  };
  const choice = await dialog.showMessageBox(mainWindow || undefined, {
    type: 'question',
    buttons: ['Allow Once', 'Always Allow', 'Deny'],
    defaultId: 2,
    cancelId: 2,
    title: `AI Companion — ${titles[capability] || 'Permission Request'}`,
    message: `Allow Glitch: ${capability}?`,
    detail: String(detail || '')
  });
  if (choice.response === 0) return 'allow_once';
  if (choice.response === 1) return 'always_allow';
  return 'deny';
}

const browserService = new BrowserAutomationService({
  headless: false,
  profileDir: path.join(app.getPath('userData'), 'chrome-cdp-profile')
});
const desktopUIAService = new DesktopUIAService();
const automationRunner = new AutomationRunner();

// Double-Escape emergency pause: only registered while an agentic task is active
let lastEscTimestamp = 0;
function registerDoubleEscKillSwitch() {
  try {
    const { globalShortcut } = require('electron');
    if (!globalShortcut.isRegistered('Escape')) {
      globalShortcut.register('Escape', () => {
        const now = Date.now();
        if (now - lastEscTimestamp <= 650) {
          lastEscTimestamp = 0;
          if (agenticLoop.isActive()) {
            agenticLoop.pause('Paused immediately by user (double Escape).');
            console.log('🛑 [Safety] Double Escape detected — pausing agentic task.');
            if (mainWindow) {
              mainWindow.webContents.send('voice-status', { state: 'listening', label: 'Paused (Esc×2)' });
            }
            if (geminiLiveInstance && geminiLiveInstance.isActive && geminiLiveInstance.isReady) {
              geminiLiveInstance.notify('Task paused immediately because the user pressed Escape twice.');
            }
          }
        } else {
          lastEscTimestamp = now;
        }
      });
    }
  } catch {}
}

function unregisterDoubleEscKillSwitch() {
  try {
    const { globalShortcut } = require('electron');
    if (globalShortcut.isRegistered('Escape')) {
      globalShortcut.unregister('Escape');
    }
  } catch {}
  lastEscTimestamp = 0;
}

const agenticLoop = new AgenticLoop({
  apiKey: process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY || null,
  browserService,
  desktopUIAService,
  permissionService,
  promptPermission: promptUserPermission,
  onStart: () => registerDoubleEscKillSwitch(),
  onStop: () => unregisterDoubleEscKillSwitch(),
  onStep: ({ step, decision }) => {
    console.log(`🤖 [Agentic Step ${step}]`, decision?.action, decision?.ref || decision?.reason || '');
    if (mainWindow) {
      mainWindow.webContents.send('voice-status', {
        state: 'listening',
        label: `Step ${step}: ${decision?.action || 'working'}`
      });
    }
  }
});

automationRunner.on('task-completed', (task) => {
  console.log(`✅ [Task Done] ${task.id} (${task.name})`);
  const summary = task.result ? String(task.result).slice(0, 180) : 'Completed.';
  if (mainWindow) {
    mainWindow.webContents.send('voice-status', { state: 'listening', label: `Done: ${task.name}` });
  }
  if (geminiLiveInstance && geminiLiveInstance.isActive && geminiLiveInstance.isReady) {
    geminiLiveInstance.notify(`Background task ${task.name} finished: ${summary}`);
  }
});

automationRunner.on('task-failed', (task) => {
  console.error(`❌ [Task Failed] ${task.id} (${task.name}):`, task.error);
  if (mainWindow) {
    mainWindow.webContents.send('voice-error', `Task ${task.name} failed: ${task.error}`);
  }
  if (geminiLiveInstance && geminiLiveInstance.isActive && geminiLiveInstance.isReady) {
    geminiLiveInstance.notify(`Background task ${task.name} failed: ${task.error}`);
  }
});


let mainWindow;

// Keep track of windows
let setupWindow;

function createSetupWindow() {
  setupWindow = new BrowserWindow({
    width: 600,
    height: 600,
    backgroundColor: '#1a1a1a',
    title: "AI Companion Setup",
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    },
    icon: APP_ICON_PATH,
    autoHideMenuBar: true
  });

  setupWindow.loadFile(path.join(__dirname, 'setup-wizard.html'));

  setupWindow.on('closed', () => {
    setupWindow = null;
  });
}

function createMainWindow() {
  const { width, height } = require('electron').screen.getPrimaryDisplay().workAreaSize;

  mainWindow = new BrowserWindow({
    width: width,
    height: height,
    x: 0,
    y: 0,
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    hasShadow: false,
    resizable: false, // Fixed size for overlay
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: false
    },
    icon: APP_ICON_PATH,
    skipTaskbar: true // Don't show in taskbar for overlay
  });

  // [FIX] Force highest Z-Order to prevent going behind other apps
  // 'screen-saver' level is one of the highest on Windows
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  // Default: Ignore mouse events (pass through)
  mainWindow.setIgnoreMouseEvents(true, { forward: true });

  // Mouse event forwarding handler
  ipcMain.on('set-ignore-mouse-events', (event, ignore, options) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;

    // console.log(`[IPC] set-ignore-mouse-events: ${ignore}`);

    if (ignore) {
      win.setIgnoreMouseEvents(true, { forward: true });
    } else {
      win.setIgnoreMouseEvents(false);
    }
  });

  // [NEW] Forward logs from Renderer to Terminal
  ipcMain.on('log-to-console', (event, msg) => {
    console.log(`[RENDERER] ${msg}`);
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));

  // Open DevTools in dev mode
  if (process.argv.includes('--dev')) {
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  console.log('🚀 AI Companion Started!');
  console.log('📍 Environment loaded:', {
    hasGeminiKey: !!process.env.GOOGLE_API_KEY
  });

  // Grant permissions for voice/mic
  mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback) => {
    const allowedPermissions = ['media', 'audioCapture'];
    if (allowedPermissions.includes(permission)) {
      callback(true);
    } else {
      callback(false);
    }
  });
}

async function initApp() {
  try {
    const { globalShortcut } = require('electron');
    // Global Hotkey for Voice Mode (Ctrl+Shift+L)
    globalShortcut.register('CommandOrControl+Shift+L', () => {
        const service = getGeminiLiveService();
        if (service.isActive) {
             service.stop();
             if(mainWindow) mainWindow.webContents.send('voice-mode-changed', false);
        } else {
             service.start();
             if(mainWindow) mainWindow.webContents.send('voice-mode-changed', true);
        }
    });

    // [NEW] Global Hotkey for UI Reset (Ctrl+Shift+R)
    // Helps users recover the UI if it disappears or gets stuck
    globalShortcut.register('CommandOrControl+Shift+R', () => {
        if (mainWindow) {
            console.log("🔄 Global Reset Triggered");
            mainWindow.webContents.send('reset-ui-controls');
        }
    });

    const creds = await CredentialService.loadCredentials();

    if (creds.isComplete) {
      createMainWindow();
    } else {
      console.log('⚠️ Credentials missing, launching setup wizard...');
      createSetupWindow();
    }
  } catch (err) {
    console.error('Initialization failed:', err);
  }
}


// [NEW] Allow Renderer to force window to top
ipcMain.on('force-top', () => {
    if (mainWindow) {
        console.log("🔝 Forcing Window to Top");
        mainWindow.setAlwaysOnTop(true, 'screen-saver');
        mainWindow.moveTop();
    }
});

// App lifecycle
app.whenReady().then(initApp);


app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
  }
});

app.on('before-quit', () => {
  stopBackgroundServices();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

// Safe external URL opener for setup wizard
ipcMain.handle('open-external-url', async (_event, rawUrl) => {
  const url = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(url)) {
    throw new Error('Only http/https URLs are allowed');
  }
  await shell.openExternal(url);
  return true;
});

// Screen Capture Handler
ipcMain.handle('take-screenshot', async () => {
  const { captureScreen } = require('./services/ScreenObserver');
  return await captureScreen();
});

// [NEW] Clean Capture: Hide overlay briefly, capture, then show
ipcMain.handle('capture-clean', async (event, options = { width: 1024, height: 576, saveToVision: false }) => {
  const { captureScreen } = require('./services/ScreenObserver');
  const win = BrowserWindow.fromWebContents(event.sender);

  if (win) {
    win.setOpacity(0); // Faster than hide()
    // Give OS a tiny bit of time to redraw (reduced to 20ms)
    await new Promise(r => setTimeout(r, 20)); 
    const img = await captureScreen(options);
    win.setOpacity(1);

    // [NEW] Logging for voice-vision if requested
    if (options.saveToVision && img) {
      try {
        const visionDir = path.join(__dirname, '..', 'vision');
        if (!fs.existsSync(visionDir)) fs.mkdirSync(visionDir, { recursive: true });
        // Use JPEG extension
        const fileName = `voice-vision-${new Date().toISOString().replace(/[:.]/g, '-')}.jpg`;
        fs.writeFileSync(path.join(visionDir, fileName), Buffer.from(img, 'base64'));
        pruneVisionFiles(visionDir);
        console.log(`📸 Voice Vision saved: ${fileName}`);
      } catch (err) {
        console.error("Failed to save voice vision:", err);
      }
    }

    return img;
  }
  return null;
});

async function createProjectWorkflow({ name, description, projectType }) {
  const ProjectScaffoldService = require('./services/ProjectScaffoldService');
  const scaffoldService = new ProjectScaffoldService();

  const detectedType = projectType || scaffoldService.detectProjectType(description || name);
  const result = scaffoldService.createProject(name, detectedType, description);

  if (!result.success) {
    return { success: false, error: result.error };
  }

  console.log('✅ Project created at:', result.projectPath);

  const EnhancedAutomation = require('./services/EnhancedAutomationService');
  const automation = new EnhancedAutomation();

  console.log('📂 Opening in VS Code...');
  const vscodeResult = await automation.openProjectInVSCode(result.projectPath);

  return {
    success: true,
    projectPath: result.projectPath,
    projectType: detectedType,
    message: `Project "${name}" created and opened in VS Code with AI assistant ready!`,
    vscodeResult
  };
}

// Shared fluent desktop input controller (single native nut-js instance)
let inputServiceInstance = null;
let goalAgentInstance = null;

function getInputService() {
  if (!inputServiceInstance) {
    const EnhancedAutomationService = require('./services/EnhancedAutomationService');
    inputServiceInstance = new EnhancedAutomationService();
  }
  return inputServiceInstance;
}

// Observe compact screen (fast upload) + open windows + quick UIA snapshot in parallel
async function observeDesktopState() {
  const { captureScreen } = require('./services/ScreenObserver');
  const uia = require('./services/UIAutomationService');
  const input = getInputService();

  const capturePromise = (async () => {
    try {
      return await captureScreen({ width: 768, height: 432, format: 'jpeg', quality: 60 });
    } catch {
      return null;
    }
  })();

  const uiaPromise = Promise.race([
    uia.listElements({ maxElements: 35 }).catch(() => ({ success: false, elements: [] })),
    new Promise((resolve) => setTimeout(() => resolve({ success: false, elements: [] }), 2500))
  ]);

  const [screenBase64, windowsList, uiaRes] = await Promise.all([
    capturePromise,
    input.getWindows().catch(() => []),
    uiaPromise
  ]);

  return {
    screenBase64,
    openWindows: windowsList.map(w => w && w.MainWindowTitle).filter(Boolean).slice(0, 15),
    activeWindow: uiaRes.window || '',
    elements: uiaRes.success ? (uiaRes.elements || []) : []
  };
}

function getGoalAgent() {
  if (!goalAgentInstance) {
    const GoalAgent = require('./core/GoalAgent');
    goalAgentInstance = new GoalAgent({
      apiKey: process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null,
      observe: observeDesktopState,
      executeAction: async (act) => {
        if (act.type === 'wait') {
          const ms = Math.min(Math.max(Number(act.ms) || 800, 100), 8000);
          await new Promise(r => setTimeout(r, ms));
          return `Waited ${ms}ms`;
        }
        return await handlePerformAction(null, act);
      },
      logger: (msg) => console.log(msg)
    });

    goalAgentInstance.on('status', (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('voice-status', payload);
      }
    });

    goalAgentInstance.on('ask-user', ({ question }) => {
      if (geminiLiveInstance && geminiLiveInstance.isActive && geminiLiveInstance.isReady) {
        geminiLiveInstance.notify(`Ask the user clearly and wait for their reply: ${question}`);
      }
    });

    goalAgentInstance.on('completed', ({ summary }) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('voice-status', { state: 'listening', detail: 'Done' });
      }
      if (geminiLiveInstance && geminiLiveInstance.isActive && geminiLiveInstance.isReady) {
        geminiLiveInstance.notify(`Goal completed: ${summary}`);
      }
    });

    goalAgentInstance.on('failed', ({ error }) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('voice-status', { state: 'error', detail: error });
      }
      if (geminiLiveInstance && geminiLiveInstance.isActive && geminiLiveInstance.isReady) {
        geminiLiveInstance.notify(`Goal could not finish: ${error}`);
      }
    });
  } else {
    goalAgentInstance.setApiKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null);
  }
  return goalAgentInstance;
}

// Convert normalized 0-1000 coords to REAL physical screen pixels (fixes Windows DPI scaling!)
function toScreenCoords(normX, normY) {
  const display = require('electron').screen.getPrimaryDisplay();
  const scale = display.scaleFactor || 1;
  const physW = Math.round(display.bounds.width * scale);
  const physH = Math.round(display.bounds.height * scale);
  const x = Math.max(0, Math.min(physW - 1, Math.round((Number(normX) / 1000) * physW)));
  const y = Math.max(0, Math.min(physH - 1, Math.round((Number(normY) / 1000) * physH)));
  return { x, y };
}

async function launchWhatsApp(shellApi) {
  try {
    await shellApi.openExternal('whatsapp:');
    return 'desktop';
  } catch {
    await shellApi.openExternal('https://web.whatsapp.com');
    return 'web';
  }
}

// Extracted logic for reusability
async function handlePerformAction(event, action) {
  const { shell } = require('electron'); // Ensure shell is available
  try {
    console.log('🤖 Performing action:', action);

    if (action.type === 'open') {
      // Prefer system default browser for simple "Open" commands
      // This is faster and uses the user's logged-in session (cookies etc)
      let url = action.url;
      if (!url.startsWith('http')) url = 'https://' + url;
      
      console.log(`Open External: ${url}`);
      browserService.setLastUrl(url);
      await shell.openExternal(url);
      return "Opened " + url;
    }

    if (action.type === 'open_folder') {
      const os = require('os');
      const raw = String(action.folder || '').trim();
      const lower = raw.toLowerCase();
      const home = os.homedir();
      const folderMap = {
        downloads: path.join(home, 'Downloads'),
        download: path.join(home, 'Downloads'),
        documents: path.join(home, 'Documents'),
        docs: path.join(home, 'Documents'),
        desktop: path.join(home, 'Desktop'),
        pictures: path.join(home, 'Pictures'),
        photos: path.join(home, 'Pictures'),
        videos: path.join(home, 'Videos'),
        music: path.join(home, 'Music'),
        home
      };
      const resolved = folderMap[lower] || path.resolve(raw);
      if (!fs.existsSync(resolved)) {
        return `Folder not found: ${resolved}`;
      }
      if (action.inNewTab) {
        const input = getInputService();
        try {
          await input.focusWindow('File Explorer');
        } catch {}
        await new Promise((r) => setTimeout(r, 150));
        await input.pressKey('ctrl+t');
        await new Promise((r) => setTimeout(r, 250));
        await input.pressKey('ctrl+l');
        await new Promise((r) => setTimeout(r, 150));
        await input.paste(resolved);
        await new Promise((r) => setTimeout(r, 120));
        await input.pressKey('enter');
        desktopUIAService.invalidate();
        return `Opened folder in new Explorer tab: ${resolved}`;
      }
      const errMsg = await shell.openPath(resolved);
      if (errMsg) return `Failed to open folder: ${errMsg}`;
      desktopUIAService.invalidate();
      return `Opened folder in File Explorer: ${resolved}`;
    }

    if (action.type === 'search') {
      // Use system browser for search too
      const query = encodeURIComponent(action.query);
      const url = `https://www.google.com/search?q=${query}`;
      await shell.openExternal(url);
      return "Searched for " + action.query;
    }

    // Phase 7: Desktop Control
    if (action.type === 'app') {
      const { spawn } = require('child_process');
      const rawApp = String(action.app || '').trim();
      const appName = rawApp.toLowerCase();

      const appMap = {
        'calculator': 'calc.exe',
        'notepad': 'notepad.exe',
        'vscode': 'code',
        'vs code': 'code',
        'visual studio code': 'code',
        'terminal': 'cmd.exe',
        'cmd': 'cmd.exe',
        'powershell': 'powershell.exe',
        'explorer': 'explorer.exe',
        'file explorer': 'explorer.exe',
        'paint': 'mspaint.exe',
        'settings': 'ms-settings:',
        'whatsapp': 'whatsapp:',
        'whats app': 'whatsapp:',
        'chrome': 'chrome',
        'google chrome': 'chrome',
        'edge': 'msedge',
        'microsoft edge': 'msedge',
        'msedge': 'msedge',
        'spotify': 'spotify',
        'firefox': 'firefox',
        'brave': 'brave'
      };

      const candidatePaths = {
        chrome: [
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
          path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
        ],
        msedge: [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
        ],
        spotify: [
          path.join(process.env.APPDATA || '', 'Spotify', 'Spotify.exe'),
          path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WindowsApps', 'Spotify.exe')
        ],
        firefox: [
          'C:\\Program Files\\Mozilla Firefox\\firefox.exe',
          'C:\\Program Files (x86)\\Mozilla Firefox\\firefox.exe'
        ],
        brave: [
          'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
          path.join(process.env.LOCALAPPDATA || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe')
        ]
      };

      const target = appMap[appName];
      if (!target && !/^[a-zA-Z0-9._\- ]+$/.test(rawApp)) {
        return `Blocked unsafe app name: ${rawApp}`;
      }

      const key = target || rawApp;

      // URI protocols (e.g. ms-settings:, whatsapp:, spotify:) open instantaneously via shell.openExternal
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:$/.test(key)) {
        if (key === 'whatsapp:') {
          const mode = await launchWhatsApp(shell);
          return `Launched WhatsApp (${mode})`;
        }
        await shell.openExternal(key);
        return "Launched " + rawApp;
      }

      // Check known Windows install paths first (fastest, zero ENOENT)
      const knownPaths = candidatePaths[key] || [];
      const foundExe = knownPaths.find(p => p && fs.existsSync(p));
      if (foundExe) {
        const child = spawn(foundExe, [], {
          detached: true,
          stdio: 'ignore',
          shell: false,
          windowsHide: false
        });
        child.on('error', (err) => {
          console.error('Failed to launch app:', foundExe, err.message);
        });
        child.unref();
        return "Launched " + rawApp;
      }

      // Fallback on Windows: use `cmd /c start "" <app>` so App Paths Registry works
      if (process.platform === 'win32') {
        const child = spawn('cmd.exe', ['/c', 'start', '""', key], {
          detached: true,
          stdio: 'ignore',
          shell: false,
          windowsHide: true
        });
        child.on('error', (err) => {
          console.error('Failed to launch app via start:', key, err.message);
        });
        child.unref();
        return "Launched " + rawApp;
      }

      const child = spawn(key, [], {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: false
      });
      child.on('error', (err) => {
        console.error('Failed to launch app:', key, err.message);
      });
      child.unref();
      return "Launching " + rawApp;
    }

    // Fluent native OS input actions (nut-js)
    if (action.type === 'type') {
      const cleanText = sanitizeTypedText(action.text);
      if (!cleanText) return 'Skipped empty text after sanitizing control tokens.';
      const input = getInputService();
      await input.type(cleanText, Boolean(action.pressEnter));
      desktopUIAService.invalidate();
      return "Typed: " + cleanText.slice(0, 60);
    }

    if (action.type === 'paste') {
      const cleanText = sanitizeTypedText(action.text);
      if (!cleanText) return 'Skipped empty text after sanitizing control tokens.';
      const input = getInputService();
      await input.paste(cleanText);
      desktopUIAService.invalidate();
      return "Pasted text";
    }

    if (action.type === 'pressKey') {
      const input = getInputService();
      const repeat = Math.max(1, Math.min(10, Number(action.repeat) || 1));
      await input.pressKey(action.key, repeat);
      desktopUIAService.invalidate();
      return repeat > 1 ? `Pressed ${action.key} (${repeat}x)` : `Pressed ${action.key}`;
    }

    if (action.type === 'click') {
      const input = getInputService();
      if (action.x !== undefined && action.y !== undefined && action.x !== null && action.y !== null) {
        const pt = toScreenCoords(action.x, action.y);
        await input.click(pt.x, pt.y, action.button || 'left', Boolean(action.double));
        return `Clicked (${pt.x}, ${pt.y})`;
      }
      await input.click(null, null, action.button || 'left', Boolean(action.double));
      return "Clicked mouse";
    }

    if (action.type === 'drag') {
      const input = getInputService();
      const from = toScreenCoords(action.fromX, action.fromY);
      const to = toScreenCoords(action.toX, action.toY);
      await input.dragAndDrop(from.x, from.y, to.x, to.y);
      return `Dragged from (${from.x}, ${from.y}) to (${to.x}, ${to.y})`;
    }

    // Semantic Windows UI Automation API actions (preferred over coordinate guessing)
    if (action.type === 'ui_list') {
      const uia = require('./services/UIAutomationService');
      const res = await uia.listElements({
        windowTitle: action.windowTitle || '',
        maxElements: action.maxElements || 50
      });
      if (!res.success) return `UI list failed: ${res.error}`;
      const summary = (res.elements || []).map(el => `[${el.controlType}] "${el.name}"`).join('; ');
      return `Window "${res.window}" controls (${(res.elements || []).length}): ${summary || '(none found)'}`;
    }

    if (action.type === 'ui_click') {
      const uia = require('./services/UIAutomationService');
      const res = await uia.clickElement({
        name: action.name,
        controlType: action.controlType || '',
        windowTitle: action.windowTitle || ''
      });
      if (!res.success) return `UI click failed: ${res.error}`;
      if (!res.invoked && res.hasBounds) {
        const input = getInputService();
        await input.click(res.x, res.y, 'left', false);
        return `Clicked "${res.name}" at exact UIA bounds (${res.x}, ${res.y})`;
      }
      return `Invoked "${res.name}" [${res.controlType}] via ${res.method}`;
    }

    if (action.type === 'ui_fill') {
      const uia = require('./services/UIAutomationService');
      const res = await uia.fillElement({
        name: action.name || '',
        value: action.value,
        windowTitle: action.windowTitle || ''
      });
      if (!res.success) return `UI fill failed: ${res.error}`;
      const input = getInputService();
      if (!res.filled) {
        if (res.hasBounds) {
          await input.click(res.x, res.y, 'left', false);
          await new Promise(r => setTimeout(r, 80));
        }
        await input.pressKey('ctrl+a');
        await input.paste(action.value);
      }
      if (action.pressEnter) {
        await new Promise(r => setTimeout(r, 60));
        await input.pressKey('enter');
      }
      return `Filled "${res.name || 'field'}" via ${res.filled ? res.method : 'bounds+paste'}${action.pressEnter ? ' + Enter' : ''}`;
    }

    if (action.type === 'scroll') {
      const input = getInputService();
      await input.scroll(action.direction || 'down', action.amount || 4);
      desktopUIAService.invalidate();
      return `Scrolled ${action.direction || 'down'}`;
    }

    if (action.type === 'focus_window') {
      const input = getInputService();
      const title = String(action.title || '').trim();
      const explorerAliases = new Set(['downloads', 'download', 'documents', 'docs', 'desktop', 'pictures', 'photos', 'videos', 'music', 'home']);
      let win = null;
      try {
        win = await input.focusWindow(title);
      } catch (err) {
        if (explorerAliases.has(title.toLowerCase())) {
          win = await input.focusWindow('File Explorer');
        } else {
          throw err;
        }
      }
      return win ? `Focused ${win.MainWindowTitle}` : `Window not found: ${title}`;
    }

    if (action.type === 'desktop_ui') {
      const op = String(action.action || 'snapshot').toLowerCase();
      if (op === 'snapshot') {
        const snap = await desktopUIAService.snapshot({ windowTitle: action.windowTitle || '' });
        if (snap.needsVisionFallback) {
          return `NEEDS_SCREEN_SHARE: ${snap.reason}`;
        }
        return `Window: ${snap.windowTitle}\n${snap.tree.slice(0, 2600)}`;
      }
      if (op === 'click_ref') {
        return await desktopUIAService.clickRef(action.ref);
      }
      if (op === 'fill_ref') {
        return await desktopUIAService.fillRef(action.ref, action.text || '', {
          pressEnter: Boolean(action.pressEnter)
        });
      }
      return `Unknown desktop_ui action: ${op}`;
    }

    if (action.type === 'agent_task') {
      agenticLoop.setApiKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null);
      const result = await agenticLoop.run({
        goal: action.goal,
        mode: action.mode || 'desktop',
        windowTitle: action.windowTitle || ''
      });
      if (result.status === 'needs_screen_share') {
        const allowed = await permissionService.check('screen_share', result.summary, promptUserPermission);
        if (allowed) {
          setScreenShareActive(true);
          return `Accessibility IDs were missing (${result.summary}). Screen sharing is now enabled so Glitch can see and guide.`;
        }
        return `Accessibility IDs were missing and user denied screen share: ${result.summary}`;
      }
      return `${result.status}: ${result.summary}`;
    }

    if (action.type === 'execute_goal') {
      const agent = getGoalAgent();
      const res = agent.start(action.goal);
      if (!res.started) return `Could not start goal: ${res.message}`;
      return `Reasoning goal started for: "${res.goal}". I will observe the screen + UI tree, act step by step, verify each step, and ask you before irreversible actions.`;
    }

    if (action.type === 'respond_to_goal') {
      const agent = getGoalAgent();
      const res = agent.respond(action.reply);
      return res.message;
    }

    if (action.type === 'stop_goal') {
      const agent = getGoalAgent();
      return agent.stop() ? 'Goal cancelled.' : 'No active goal to stop.';
    }

    // --- Files & Shell (sandboxed + user confirmation for risky actions) ---
    if (action.type === 'file') {
      const { handleFileAction, isAllowedPath } = require('./tools/files');
      if (String(action.operation || '').toLowerCase() === 'write') {
        const check = isAllowedPath(action.path);
        if (!check.allowed) return `Blocked: ${check.reason}`;
        if (fs.existsSync(check.resolved)) {
          const confirm = await dialog.showMessageBox(mainWindow || undefined, {
            type: 'warning',
            buttons: ['Allow Overwrite', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
            title: 'AI Companion — Confirm File Write',
            message: `Overwrite existing file?\n${check.resolved}`
          });
          if (confirm.response !== 0) return 'Cancelled by user.';
        }
      }
      return await handleFileAction(action);
    }

    if (action.type === 'shell') {
      const { handleShellAction } = require('./tools/shell');
      const confirm = await dialog.showMessageBox(mainWindow || undefined, {
        type: 'question',
        buttons: ['Run Command', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'AI Companion — Confirm Shell Command',
        message: 'Allow Glitch to run this command?',
        detail: String(action.command || '')
      });
      if (confirm.response !== 0) return 'Cancelled by user.';
      return await handleShellAction({ ...action, confirmed: true });
    }

    if (action.type === 'project') {
      return await createProjectWorkflow({
        name: action.name,
        description: action.description || '',
        projectType: action.projectType || null
      });
    }

    if (action.type === 'browser') {
      return await browserService.run(action);
    }

    if (action.type === 'memory_save') {
      memoryService.setApiKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null);
      return await memoryService.addMemory({ text: action.text, key: action.key || null });
    }

    if (action.type === 'memory_search') {
      memoryService.setApiKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null);
      const matches = await memoryService.search(action.query, { topK: 5 });
      return matches.length > 0
        ? matches.map((m) => `- ${m.text}`).join('\n')
        : 'No matching memories found.';
    }

    if (action.type === 'list_tasks') {
      const tasks = automationRunner.listTasks();
      return tasks.length > 0
        ? tasks.slice(0, 10).map((t) => `${t.id}: ${t.name} [${t.status}]`).join('\n')
        : 'No background tasks yet.';
    }

    if (action.type === 'capture_screen') {
      const { captureScreen } = require('./services/ScreenObserver');
      const service = getGeminiLiveService();
      if (mainWindow) {
        mainWindow.setOpacity(0);
        await new Promise((r) => setTimeout(r, 30));
      }
      let img;
      try {
        img = await captureScreen({ width: 1024, height: 576, format: 'jpeg', quality: 72 });
      } finally {
        if (mainWindow) mainWindow.setOpacity(1);
      }
      if (service && service.isActive && service.isReady && img) {
        service.sendImageChunk(img);
        return 'Captured one screenshot and sent it to you.';
      }
      return 'Screenshot captured, but Live Voice is not ready yet.';
    }

    if (action.type === 'request_screen_share') {
      const mode = String(action.action || 'start').toLowerCase();
      if (mode === 'stop') {
        setScreenShareActive(false);
        return 'Live screen sharing stopped.';
      }
      if (visionInterval) {
        return 'Live screen sharing is already active.';
      }
      const allowed = await permissionService.check(
        'screen_share',
        String(action.reason || 'Glitch wants to watch your screen to help with this task.'),
        promptUserPermission
      );
      if (!allowed) {
        return 'User denied live screen sharing.';
      }
      setScreenShareActive(true);
      return 'Live screen sharing started (changed frames only).';
    }

    return "Unknown action";
  } catch (error) {
    console.error('Automation failed:', error);
    return "Failed: " + error.message;
  }
}

// Browser Automation Handler
ipcMain.handle('perform-action', handlePerformAction);

// Project Creation Handler
ipcMain.handle('create-project', async (event, { name, description, projectType }) => {
  try {
    console.log('🚀 Creating project:', name, projectType);
    return await createProjectWorkflow({ name, description, projectType });
  } catch (error) {
    console.error('Project creation failed:', error);
    return { success: false, error: error.message };
  }
});

// Gemini Live Voice Mode Setup
let geminiLiveInstance = null;
function getGeminiLiveService() {
  if (!geminiLiveInstance) {
    const GeminiLiveService = require('./services/GeminiLiveService');
    const voiceName = process.env.GEMINI_VOICE_NAME || "Aoede";
    geminiLiveInstance = new GeminiLiveService(process.env.GEMINI_API_KEY, voiceName);

    geminiLiveInstance.on('audio', (data) => {
      if (mainWindow) {
        mainWindow.webContents.send('play-audio-chunk', data);
      }
    });

    geminiLiveInstance.on('interrupted', () => {
      if (mainWindow) {
        mainWindow.webContents.send('voice-interrupted');
      }
    });

    geminiLiveInstance.on('error', (msg) => {
      if (mainWindow) {
        mainWindow.webContents.send('voice-error', msg);
      }
    });

    geminiLiveInstance.on('status', (payload) => {
      if (mainWindow) {
        mainWindow.webContents.send('voice-status', payload);
      }
    });

    geminiLiveInstance.on('closed', ({ code, reason }) => {
      if (mainWindow) {
        mainWindow.webContents.send('voice-mode-changed', false);
        if (code !== 1000 && reason) {
          mainWindow.webContents.send('voice-error', `Live disconnected (${code}): ${reason}`);
        }
      }
    });

    geminiLiveInstance.setActionHandler(async (action) => {
      return await handlePerformAction(null, action);
    });

    geminiLiveInstance.setAutomationRunner(automationRunner);

    memoryService.setApiKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || null);
    buildMemoryContext(memoryService, { maxMemories: 5 })
      .then((ctx) => geminiLiveInstance && geminiLiveInstance.setContextText(ctx))
      .catch(() => {});
  }
  return geminiLiveInstance;
}

ipcMain.handle('toggle-voice-mode', async () => {
  const service = getGeminiLiveService();
  if (service.isActive) {
    service.stop();
    if(mainWindow) mainWindow.webContents.send('voice-mode-changed', false);
    return false;
  } else {
    service.start();
    if(mainWindow) mainWindow.webContents.send('voice-mode-changed', true);
    return true;
  }
});

ipcMain.on('audio-input-chunk', (event, chunk) => {
   const service = getGeminiLiveService();
   if (service.isActive) {
       // chunk is usually base64 from renderer
       service.sendAudioChunk(chunk);
   }
});

let visionInterval = null;
let lastVisionFingerprint = null;

function stopBackgroundServices() {
  if (visionInterval) {
    clearInterval(visionInterval);
    visionInterval = null;
  }
  lastVisionFingerprint = null;
  if (geminiLiveInstance) {
    try {
      if (geminiLiveInstance.isActive) geminiLiveInstance.stop();
    } catch (e) {
      console.warn('Failed to stop GeminiLiveService:', e.message);
    }
    geminiLiveInstance = null;
  }
  if (goalAgentInstance) {
    try { goalAgentInstance.stop(); } catch {}
    goalAgentInstance = null;
  }
  try {
    const InputController = require('./services/InputController');
    InputController.shutdown();
  } catch {}
  browserService.close().catch(() => {});
}

function setScreenShareActive(isActive) {
  const service = getGeminiLiveService();

  // Avoid repeatedly restarting the interval when sharing is already active
  if (isActive && visionInterval) {
    return;
  }

  service.setVisionEnabled(Boolean(isActive));

  if (mainWindow) {
    mainWindow.webContents.send('screen-share-changed', Boolean(isActive));
  }

  if (isActive) {
    console.log('👁️ Live Screen Share Activated');
    lastVisionFingerprint = null;
    visionInterval = setInterval(async () => {
      try {
        if (!service.isActive || !service.isReady) return;

        const { captureScreen, fingerprintDiff } = require('./services/ScreenObserver');
        const frame = await captureScreen({
          width: 768,
          height: 432,
          format: 'jpeg',
          quality: 65,
          includeFingerprint: true
        });

        if (lastVisionFingerprint && fingerprintDiff(frame.fingerprint, lastVisionFingerprint) < 0.015) {
          return;
        }
        lastVisionFingerprint = frame.fingerprint;
        service.sendImageChunk(frame.data);

        if (process.env.DEBUG_VISION === 'true') {
          const visionDir = path.join(__dirname, '..', 'vision');
          if (!fs.existsSync(visionDir)) fs.mkdirSync(visionDir, { recursive: true });
          await fs.promises.writeFile(
            path.join(visionDir, 'latest_vision_capture.jpg'),
            Buffer.from(frame.data, 'base64')
          );
        }
      } catch (e) {
        console.error('Vision Loop Error:', e);
      }
    }, 2000);
  } else {
    console.log('👁️ Live Screen Share Deactivated');
    if (visionInterval) {
      clearInterval(visionInterval);
      visionInterval = null;
    }
    lastVisionFingerprint = null;
  }
}

ipcMain.on('vision-mode-changed', (_event, isActive) => {
  setScreenShareActive(Boolean(isActive));
});
// End Gemini Live Setup

ipcMain.handle('save-setup-info', async (event, data) => {
  CredentialService.saveCredentials(data);
  
  // Reset AI service instances so they pick up the new voice/key on next use
  stopBackgroundServices();
  console.log('🔄 AI services reset with new settings');
  
  return true;
});

// [NEW] Allow Setup Wizard to read existing keys for editing
ipcMain.handle('get-saved-credentials', async () => {
  return await CredentialService.loadCredentials();
});

ipcMain.on('setup-complete', () => {
  if (setupWindow) {
    setupWindow.close();
    createMainWindow();
  }
});

ipcMain.handle('reset-credentials', async () => {
  CredentialService.clearCredentials();
  console.log('🧹 Credentials cleared. Relaunching...');
  app.relaunch();
  app.exit(0);
});

ipcMain.handle('open-settings', () => {
  console.log('⚙️ Opening settings (Setup Wizard)...');
  stopBackgroundServices();
  createSetupWindow();
  if (mainWindow) mainWindow.close();
});

ipcMain.handle('quit-app', () => {
  console.log('👋 Quitting app...');
  app.quit();
});

console.log('✅ Electron app initialized');