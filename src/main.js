// src/main.js - Electron Main Process
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
// [FIX] Explicit path for production (.env is in app root, main.js is in src/)
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const CredentialService = require('./services/CredentialService');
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
      nodeIntegration: true,
      contextIsolation: false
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
      nodeIntegration: true,
      contextIsolation: false,
      enableRemoteModule: true,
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

const Automation = require('./automation');
const GameAgent = require('./ai/GameAgent');

let gameAgentInstance = null;

// [NEW] Clean Capture Logic for the Agent
async function cleanCapture(options) {
  if (!mainWindow) return null;

  // Hide overlay to prevent AI from clicking its own UI
  mainWindow.setOpacity(0);
  await new Promise(r => setTimeout(r, 60)); // Wait for redraw

  const { captureScreen } = require('./services/ScreenObserver');
  const img = await captureScreen(options);

  mainWindow.setOpacity(1);
  return img;
}

function getGameAgent() {
  if (!gameAgentInstance) {
    try {
      console.log('🎯 Creating GameAgent instance...');
      gameAgentInstance = new GameAgent(
        process.env.GEMINI_API_KEY,
        (msg) => {
          // Logger: Send to all windows for log display
          BrowserWindow.getAllWindows().forEach(win => {
            win.webContents.send('agent-log', msg);
          });
          console.log(msg);
        },
        cleanCapture,
        (text) => {
          // Prefer active Gemini Live voice for a single consistent voice;
          // fall back to renderer system TTS only when Live is inactive.
          if (geminiLiveInstance && geminiLiveInstance.isActive && geminiLiveInstance.speakText(text)) {
            return;
          }
          BrowserWindow.getAllWindows().forEach(win => {
            win.webContents.send('agent-speak', text);
          });
        }
      );
      console.log('✅ GameAgent created successfully');
    } catch (error) {
      console.error('❌ Failed to create GameAgent:', error.message);
      console.error('Stack:', error.stack);
      throw error;
    }
  }
  return gameAgentInstance;
}

// IPC handlers
ipcMain.handle('get-env', (event, key) => {
  return process.env[key];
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

// Retain at most MAX_VISION_FILES timestamped captures on disk
function pruneVisionFiles(visionDir) {
  try {
    const { MAX_VISION_FILES } = require('../config/apiConfig');
    const maxFiles = MAX_VISION_FILES || 20;
    const files = fs.readdirSync(visionDir)
      .filter(f => /\.(jpg|jpeg|png)$/i.test(f) && f !== 'latest_vision_capture.jpg')
      .map(f => ({ name: f, mtime: fs.statSync(path.join(visionDir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);

    for (const old of files.slice(maxFiles)) {
      fs.unlinkSync(path.join(visionDir, old.name));
    }
  } catch (err) {
    console.warn('Vision pruning skipped:', err.message);
  }
}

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
      await shell.openExternal(url);
      return "Opened " + url;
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
        'explorer': 'explorer.exe',
        'chrome': 'chrome.exe'
      };

      const target = appMap[appName];
      if (!target) {
        // Reject potentially unsafe strings containing shell metacharacters
        if (!/^[a-zA-Z0-9._\- ]+$/.test(rawApp)) {
          return `Blocked unsafe app name: ${rawApp}`;
        }
      }

      const executable = target || rawApp;
      const child = spawn(executable, [], {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: false
      });
      child.on('error', (err) => {
        console.error('Failed to launch app:', executable, err.message);
      });
      child.unref();
      return "Launching " + rawApp;
    }

    // Phase 7: Typing (Keyboard Simulation)
    if (action.type === 'type') {
      const InputController = require('./services/InputController');
      InputController.type(action.text);
      return "Typing: " + action.text;
    }

    // [NEW] Paste Text
    if (action.type === 'paste') {
        const { clipboard } = require('electron');
        const InputController = require('./services/InputController');
        
        clipboard.writeText(action.text);
        
        // Ctrl + V
        InputController.keyDown('ctrl');
        setTimeout(() => InputController.pressKey('v'), 50);
        setTimeout(() => InputController.keyUp('ctrl'), 100);
        
        return "Pasted text";
    }

    // Phase 8: Real-time Input
    if (action.type === 'pressKey') {
      const InputController = require('./services/InputController');
      InputController.pressKey(action.key);
      return "Pressed " + action.key;
    }

    if (action.type === 'click') {
      const InputController = require('./services/InputController');
      InputController.click();
      return "Clicked mouse";
    }

    // --- BEAST MODE: Files & Shell ---
    if (action.type === 'file') {
      const { handleFileAction } = require('./tools/files');
      return await handleFileAction(action);
    }

    if (action.type === 'shell') {
      const { handleShellAction } = require('./tools/shell');
      return await handleShellAction(action);
    }

    if (action.type === 'project') {
      return await createProjectWorkflow({
        name: action.name,
        description: action.description || '',
        projectType: action.projectType || null
      });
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

// Game Agent IPC
ipcMain.handle('start-game-agent', async (event, instruction) => {
  const agent = getGameAgent();
  agent.start(instruction);
  return "Game Agent Started";
});

// Gemini Live Voice Mode Setup
let geminiLiveInstance = null;
function getGeminiLiveService() {
  if (!geminiLiveInstance) {
    const GeminiLiveService = require('./services/GeminiLiveService');
    const agent = getGameAgent();
    // [NEW] Pass voice preference
    const voiceName = process.env.GEMINI_VOICE_NAME || "Puck";
    geminiLiveInstance = new GeminiLiveService(process.env.GEMINI_API_KEY, agent, voiceName);
    
    // Wire up audio output
    geminiLiveInstance.on('audio', (data) => {
      if (mainWindow) {
        mainWindow.webContents.send('play-audio-chunk', data);
      }
    });

    // [FIX] Use synchronous handler instead of event to ensure AI waits for result
    geminiLiveInstance.setActionHandler(async (action) => {
        // console.log(`[GeminiLive] Executing Action:`, action);
        return await handlePerformAction(null, action);
    });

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
  if (gameAgentInstance) {
    try {
      if (gameAgentInstance.isActive) gameAgentInstance.stop();
    } catch (e) {
      console.warn('Failed to stop GameAgent:', e.message);
    }
    gameAgentInstance = null;
  }
}

ipcMain.on('vision-mode-changed', (event, isActive) => {
   const service = getGeminiLiveService();
   service.setVisionEnabled(isActive); // [NEW] Enforce permissions
   
   if (isActive) {
       console.log("👁️ Vision Mode Activated");
       if (visionInterval) clearInterval(visionInterval);
       
       // Start Vision Loop (Every 2 seconds, deduplicated by pixel fingerprint)
       lastVisionFingerprint = null;
       visionInterval = setInterval(async () => {
           try {
                // If service isn't active, no need to capture
                if (!service.isActive) return;

                const { captureScreen, fingerprintDiff } = require('./services/ScreenObserver');
                // Ambient live vision uses compact 768x432 JPEG q65 for low latency and token cost
                const frame = await captureScreen({
                    width: 768,
                    height: 432,
                    format: 'jpeg',
                    quality: 65,
                    includeFingerprint: true
                });

                // Skip unchanged frames (threshold ~1.5% mean pixel diff)
                if (lastVisionFingerprint && fingerprintDiff(frame.fingerprint, lastVisionFingerprint) < 0.015) {
                    return;
                }
                lastVisionFingerprint = frame.fingerprint;

                // Send to Gemini Live
                service.sendImageChunk(frame.data);

                // Optional async debug snapshot (disabled by default to avoid disk churn)
                if (process.env.DEBUG_VISION === 'true') {
                    const visionDir = path.join(__dirname, '..', 'vision');
                    if (!fs.existsSync(visionDir)) fs.mkdirSync(visionDir, { recursive: true });
                    await fs.promises.writeFile(
                        path.join(visionDir, 'latest_vision_capture.jpg'),
                        Buffer.from(frame.data, 'base64')
                    );
                }

           } catch (e) {
               console.error("Vision Loop Error:", e);
           }
       }, 2000); 

   } else {
       console.log("👁️ Vision Mode Deactivated");
       if (visionInterval) {
           clearInterval(visionInterval);
           visionInterval = null;
       }
   }
});
// End Gemini Live Setup

ipcMain.handle('stop-game-agent', async () => {
  const agent = getGameAgent();
  agent.stop();
  return "Game Agent Stopped";
});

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