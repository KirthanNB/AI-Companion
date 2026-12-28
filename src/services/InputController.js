const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

let pythonProcess = null;
let bridgeReady = false;
let isRestarting = false;
const pendingCommands = [];

function flushPendingCommands() {
    while (bridgeReady && pendingCommands.length > 0 && pythonProcess && pythonProcess.stdin && pythonProcess.stdin.writable) {
        const next = pendingCommands.shift();
        try {
            pythonProcess.stdin.write(JSON.stringify(next) + '\n');
        } catch {
            pendingCommands.unshift(next);
            break;
        }
    }
}

function getPythonCandidates() {
    const projectRoot = path.join(__dirname, '..', '..');
    const candidates = [];

    // Prefer project virtual environment if present
    const venvPython = process.platform === 'win32'
        ? path.join(projectRoot, 'venv', 'Scripts', 'python.exe')
        : path.join(projectRoot, 'venv', 'bin', 'python');

    if (fs.existsSync(venvPython)) {
        candidates.push(venvPython);
    }

    candidates.push('python', 'python3', 'py');
    return candidates;
}

function cleanupPythonProcess() {
    if (pythonProcess) {
        try {
            pythonProcess.stdin.removeAllListeners();
            pythonProcess.stdout.removeAllListeners();
            pythonProcess.stderr.removeAllListeners();
            pythonProcess.removeAllListeners();
            if (!pythonProcess.killed) {
                pythonProcess.kill();
            }
        } catch (e) {
            // Ignore cleanup errors
        }
        pythonProcess = null;
    }
    bridgeReady = false;
}

function startPythonBridge() {
    if (pythonProcess || isRestarting) return;

    isRestarting = true;
    const scriptPath = path.join(__dirname, 'input_bridge.py');

    // Prefer project venv/, then fall back to system Python commands
    const pythonCommands = getPythonCandidates();
    let attemptIndex = 0;

    function tryNextPython() {
        if (attemptIndex >= pythonCommands.length) {
            console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
            console.error('❌ PYTHON NOT FOUND');
            console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
            console.error('Agent Mode requires Python to be installed.');
            console.error('');
            console.error('1. Install Python from: https://www.python.org/downloads/');
            console.error('2. Make sure to check "Add Python to PATH" during installation');
            console.error('3. After installing Python, run: pip install -r requirements.txt');
            console.error('4. Restart the application');
            console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
            isRestarting = false;
            return;
        }

        const cmd = pythonCommands[attemptIndex];
        console.log(`🐍 Attempting to start Python bridge with: ${cmd}`);

        try {
            pythonProcess = spawn(cmd, [scriptPath]);

            // Handle stdin errors to prevent EPIPE crashes
            pythonProcess.stdin.on('error', (err) => {
                console.error('Python bridge stdin error:', err.message);
                cleanupPythonProcess();
            });

            pythonProcess.stdout.on('data', (data) => {
                const output = data.toString().trim();
                if (output.includes('success') || output.includes('ready')) {
                    bridgeReady = true;
                    flushPendingCommands();
                }
                console.log('Python Bridge:', output);
            });

            pythonProcess.stderr.on('data', (data) => {
                const error = data.toString();
                console.error('Python Bridge Error:', error);

                // Check for missing pydirectinput dependency
                if (error.includes('pydirectinput not installed')) {
                    console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
                    console.error('❌ MISSING PYTHON DEPENDENCIES');
                    console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
                    console.error('Agent Mode requires Python packages to control mouse/keyboard.');
                    console.error('');
                    console.error('To fix this, run:');
                    console.error('   pip install -r requirements.txt');
                    console.error('');
                    console.error('Or manually:');
                    console.error('   pip install pydirectinput pyperclip');
                    console.error('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
                    cleanupPythonProcess();
                    isRestarting = false;
                    return;
                }

                // If it's a "not found" error, try next command
                if (error.includes('not found') || error.includes('No module')) {
                    cleanupPythonProcess();
                    attemptIndex++;
                    setTimeout(tryNextPython, 100);
                }
            });

            pythonProcess.on('close', (code) => {
                console.log(`Python bridge exited with code ${code}`);
                cleanupPythonProcess();
            });

            pythonProcess.on('error', (err) => {
                console.error(`Failed to start ${cmd}:`, err.message);
                cleanupPythonProcess();
                attemptIndex++;
                setTimeout(tryNextPython, 100);
            });

            // Give it a moment to fail or succeed
            setTimeout(() => {
                if (pythonProcess && !pythonProcess.killed) {
                    console.log(`✅ Python bridge started successfully with ${cmd}`);
                    isRestarting = false;
                }
            }, 500);

        } catch (err) {
            console.error(`Error spawning ${cmd}:`, err);
            cleanupPythonProcess();
            attemptIndex++;
            setTimeout(tryNextPython, 100);
        }
    }

    tryNextPython();
}

function sendCommand(command) {
    if (!pythonProcess || !pythonProcess.stdin || pythonProcess.killed || !bridgeReady) {
        if (pendingCommands.length < 50) pendingCommands.push(command);
        if (!pythonProcess || pythonProcess.killed) {
            console.warn('⚠️ Python bridge starting — command queued');
            startPythonBridge();
        }
        return;
    }

    // Check if stdin is writable
    if (!pythonProcess.stdin.writable) {
        if (pendingCommands.length < 50) pendingCommands.push(command);
        console.warn('⚠️ Python bridge stdin not writable. Restarting...');
        cleanupPythonProcess();
        startPythonBridge();
        return;
    }

    try {
        pythonProcess.stdin.write(JSON.stringify(command) + '\n');
        console.log('📤 Sent to Python:', command.type);
    } catch (err) {
        console.error('Failed to send command:', err.message);
        cleanupPythonProcess();
    }
}

const InputController = {
    isEnabled: () => true, // Assuming python works

    moveMouse: (x, y) => {
        sendCommand({ type: 'mouseMove', x, y });
    },

    click: (button = "left") => {
        sendCommand({ type: 'click', button });
    },

    type: (text) => {
        sendCommand({ type: 'type', text });
    },

    // [NEW] Paste function for bulk text
    paste: (text) => {
        // We will send a special 'paste' command
        sendCommand({ type: 'paste', text });
    },

    pressKey: (key) => {
        sendCommand({ type: 'press', key });
    },

    keyDown: (key) => {
        sendCommand({ type: 'keyDown', key });
    },

    keyUp: (key) => {
        sendCommand({ type: 'keyUp', key });
    },

    ensureStarted: () => {
        startPythonBridge();
    },

    shutdown: () => {
        cleanupPythonProcess();
    }
};

// Bridge starts lazily on first command (or via InputController.ensureStarted())

module.exports = InputController;
