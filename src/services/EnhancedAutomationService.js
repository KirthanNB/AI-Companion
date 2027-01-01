// src/services/EnhancedAutomationService.js
const { mouse, keyboard, screen, straightTo, Point, Region, Button, Key } = require('@nut-tree-fork/nut-js');
const { exec, spawn } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);

/**
 * Single fluent OS input & window automation service using nut-js.
 * Handles mouse moves, clicks, double/right clicks, drag-and-drop, scrolling,
 * hotkeys (a-z, 0-9, F1-F12), safe clipboard pasting, and window focusing.
 */
class EnhancedAutomationService {
    constructor() {
        mouse.config.autoDelayMs = 5;
        mouse.config.mouseSpeed = 2400; // Crisp, fluent human-like pointer speed
        keyboard.config.autoDelayMs = 5;
    }

    /**
     * Get list of open windows with titles (Windows only).
     */
    async getWindows() {
        if (process.platform !== 'win32') return [];
        try {
            const { stdout } = await execPromise(
                `powershell -NoProfile -Command "Get-Process | Where-Object {$_.MainWindowTitle -ne ''} | Select-Object MainWindowTitle, ProcessName, Id | ConvertTo-Json"`,
                { windowsHide: true, timeout: 4000 }
            );
            const trimmed = stdout.trim();
            if (!trimmed) return [];
            const windows = JSON.parse(trimmed);
            return Array.isArray(windows) ? windows : [windows];
        } catch {
            return [];
        }
    }

    async findWindow(titlePattern) {
        const pattern = String(titlePattern || '').trim().toLowerCase();
        const windows = await this.getWindows();
        if (pattern === 'file explorer' || pattern === 'explorer') {
            const byProc = windows.find(w =>
                w && String(w.ProcessName || '').toLowerCase() === 'explorer' && w.MainWindowTitle
            );
            if (byProc) return byProc;
        }
        return windows.find(w =>
            w && w.MainWindowTitle && w.MainWindowTitle.toLowerCase().includes(pattern)
        ) || null;
    }

    /**
     * Restore (if minimized) and focus a window by partial title match.
     */
    async focusWindow(titlePattern) {
        if (process.platform !== 'win32') return null;
        const win = await this.findWindow(titlePattern);
        if (!win) {
            throw new Error(`Window not found: ${titlePattern}`);
        }

        const pid = Number(win.Id);
        if (!Number.isInteger(pid) || pid <= 0) {
            throw new Error(`Invalid window PID for ${titlePattern}`);
        }

        const ps = [
            'Add-Type -TypeDefinition @"',
            'using System;',
            'using System.Runtime.InteropServices;',
            'public class Win32Focus {',
            '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
            '  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);',
            '  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);',
            '}',
            '"@',
            `$h = (Get-Process -Id ${pid} -ErrorAction SilentlyContinue).MainWindowHandle`,
            'if ($h -and $h -ne [IntPtr]::Zero) {',
            '  if ([Win32Focus]::IsIconic($h)) { [Win32Focus]::ShowWindowAsync($h, 9) | Out-Null }',
            '  [Win32Focus]::SetForegroundWindow($h) | Out-Null',
            '}'
        ].join('\n');

        const encoded = Buffer.from(ps, 'utf16le').toString('base64');
        await execPromise(`powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encoded}`, {
            windowsHide: true,
            timeout: 6000
        });
        await new Promise(r => setTimeout(r, 150));
        return win;
    }

    async moveMouse(x, y, smooth = true) {
        const pt = new Point(Math.round(x), Math.round(y));
        if (smooth) {
            await mouse.move(straightTo(pt));
        } else {
            await mouse.setPosition(pt);
        }
    }

    _resolveButton(button = 'left') {
        if (typeof button !== 'string') return button;
        const b = button.toLowerCase();
        if (b === 'right') return Button.RIGHT;
        if (b === 'middle') return Button.MIDDLE;
        return Button.LEFT;
    }

    async click(x = null, y = null, button = 'left', isDouble = false) {
        if (x !== null && y !== null) {
            await this.moveMouse(x, y, true);
            await new Promise(r => setTimeout(r, 40));
        }
        const btn = this._resolveButton(button);
        if (isDouble) {
            await mouse.doubleClick(btn);
        } else {
            await mouse.click(btn);
        }
    }

    async doubleClick(x = null, y = null) {
        await this.click(x, y, 'left', true);
    }

    async dragAndDrop(fromX, fromY, toX, toY) {
        await this.moveMouse(fromX, fromY, true);
        await new Promise(r => setTimeout(r, 60));
        await mouse.pressButton(Button.LEFT);
        try {
            await new Promise(r => setTimeout(r, 80));
            await this.moveMouse(toX, toY, true);
            await new Promise(r => setTimeout(r, 80));
        } finally {
            await mouse.releaseButton(Button.LEFT);
        }
    }

    async scroll(direction = 'down', amount = 4) {
        const steps = Math.max(1, Math.min(20, Number(amount) || 4)) * 120;
        const dir = String(direction || 'down').toLowerCase();
        if (dir === 'up') await mouse.scrollUp(steps);
        else if (dir === 'left') await mouse.scrollLeft(steps);
        else if (dir === 'right') await mouse.scrollRight(steps);
        else await mouse.scrollDown(steps);
    }

    /**
     * Type or paste text reliably. Uses clipboard paste for speed & Unicode safety
     * when filling forms or typing longer text.
     */
    async type(text, pressEnter = false) {
        const value = String(text ?? '');
        if (value.length > 0) {
            if (value.length > 15 || /[^\x20-\x7E]/.test(value)) {
                await this.paste(value);
            } else {
                await keyboard.type(value);
            }
        }
        if (pressEnter) {
            await new Promise(r => setTimeout(r, 40));
            await this.pressKey('enter');
        }
    }

    /**
     * Press a key or hotkey combo (e.g. 'ctrl+w', 'ctrl+shift+t', 'alt+f4', 'enter').
     * Guarantees modifiers are released in finally so keys never get stuck.
     */
    async pressKey(keyCombo, repeat = 1) {
        const parts = String(keyCombo || '')
            .toLowerCase()
            .split('+')
            .map(s => s.trim())
            .filter(Boolean);
        if (parts.length === 0) return;

        const count = Math.max(1, Math.min(10, Number(repeat) || 1));
        const keys = parts.map(k => this.mapKey(k));
        const modifiers = keys.slice(0, -1);
        const mainKey = keys[keys.length - 1];

        for (let i = 0; i < count; i++) {
            const held = [];
            try {
                for (const mod of modifiers) {
                    await keyboard.pressKey(mod);
                    held.push(mod);
                }
                await keyboard.pressKey(mainKey);
                await keyboard.releaseKey(mainKey);
            } finally {
                for (let j = held.length - 1; j >= 0; j--) {
                    try { await keyboard.releaseKey(held[j]); } catch {}
                }
            }
            if (i < count - 1) {
                await new Promise(r => setTimeout(r, 90));
            }
        }
    }

    /**
     * Map key names (modifiers, nav, F1-F12, A-Z, 0-9) to nut-js Key enum values.
     */
    mapKey(keyName) {
        const k = String(keyName || '').toLowerCase().trim();
        const keyMap = {
            enter: Key.Enter,
            return: Key.Enter,
            escape: Key.Escape,
            esc: Key.Escape,
            tab: Key.Tab,
            space: Key.Space,
            backspace: Key.Backspace,
            delete: Key.Delete,
            del: Key.Delete,
            insert: Key.Insert,
            ctrl: Key.LeftControl,
            control: Key.LeftControl,
            alt: Key.LeftAlt,
            shift: Key.LeftShift,
            win: Key.LeftSuper,
            windows: Key.LeftSuper,
            cmd: Key.LeftSuper,
            super: Key.LeftSuper,
            up: Key.Up,
            down: Key.Down,
            left: Key.Left,
            right: Key.Right,
            home: Key.Home,
            end: Key.End,
            pageup: Key.PageUp,
            pagedown: Key.PageDown,
            minus: Key.Minus,
            '-': Key.Minus,
            equal: Key.Equal,
            '=': Key.Equal,
            plus: Key.Add,
            '+': Key.Add,
            comma: Key.Comma,
            ',': Key.Comma,
            period: Key.Period,
            '.': Key.Period,
            slash: Key.Slash,
            '/': Key.Slash,
            f1: Key.F1, f2: Key.F2, f3: Key.F3, f4: Key.F4,
            f5: Key.F5, f6: Key.F6, f7: Key.F7, f8: Key.F8,
            f9: Key.F9, f10: Key.F10, f11: Key.F11, f12: Key.F12,
            '0': Key.Num0, '1': Key.Num1, '2': Key.Num2, '3': Key.Num3, '4': Key.Num4,
            '5': Key.Num5, '6': Key.Num6, '7': Key.Num7, '8': Key.Num8, '9': Key.Num9,
            a: Key.A, b: Key.B, c: Key.C, d: Key.D, e: Key.E, f: Key.F, g: Key.G,
            h: Key.H, i: Key.I, j: Key.J, k: Key.K, l: Key.L, m: Key.M, n: Key.N,
            o: Key.O, p: Key.P, q: Key.Q, r: Key.R, s: Key.S, t: Key.T, u: Key.U,
            v: Key.V, w: Key.W, x: Key.X, y: Key.Y, z: Key.Z
        };

        if (keyMap[k] !== undefined) return keyMap[k];
        throw new Error(`Unsupported key name: ${keyName}`);
    }

    async captureScreen() {
        return await screen.grab();
    }

    async captureRegion(x, y, width, height) {
        return await screen.grabRegion(new Region(x, y, width, height));
    }

    /**
     * Safe clipboard write + Ctrl+V without shell/PowerShell string interpolation.
     */
    async paste(text) {
        const value = String(text ?? '');
        try {
            const { clipboard } = require('electron');
            if (clipboard && typeof clipboard.writeText === 'function') {
                clipboard.writeText(value);
                await new Promise(r => setTimeout(r, 60));
                await this.pressKey('ctrl+v');
                return;
            }
        } catch {}

        try {
            if (process.platform === 'win32') {
                await new Promise((resolve, reject) => {
                    const proc = spawn('powershell', ['-NoProfile', '-Command', 'Set-Clipboard -Value ([Console]::In.ReadToEnd())'], {
                        windowsHide: true
                    });
                    proc.on('error', reject);
                    proc.on('close', (code) => code === 0 ? resolve() : reject(new Error(`Clipboard exit ${code}`)));
                    proc.stdin.end(value, 'utf8');
                });
                await new Promise(r => setTimeout(r, 100));
                await this.pressKey('ctrl+v');
                return;
            }
        } catch (e) {
            console.error('Clipboard Error:', e.message);
        }
        await keyboard.type(value);
    }

    async launchApp(appName) {
        await this.pressKey('win');
        await new Promise(r => setTimeout(r, 350));
        await this.type(appName, true);
    }

    async runCommand(command) {
        await this.pressKey('win+r');
        await new Promise(r => setTimeout(r, 350));
        await this.type(command, true);
    }

    async openInVSCode(folderPath) {
        try {
            await execPromise(`code "${folderPath}"`);
            await new Promise(r => setTimeout(r, 2500));
            return { success: true, message: `Opened ${folderPath} in VS Code` };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    async triggerVSCodeAI() {
        try {
            await this.focusWindow('Visual Studio Code');
            await new Promise(r => setTimeout(r, 300));
            await this.pressKey('ctrl+i');
            return { success: true, message: 'Triggered VS Code AI assistant (Ctrl+I)' };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }

    async openProjectInVSCode(folderPath) {
        const openResult = await this.openInVSCode(folderPath);
        if (!openResult.success) return openResult;
        await this.triggerVSCodeAI();
        return { success: true, message: 'Opened project in VS Code and triggered AI assistant' };
    }
}

module.exports = EnhancedAutomationService;
