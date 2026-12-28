// src/core/ToolRegistry.js
// Single source of truth for all tool definitions, execution mode, and safety level.

const TOOLS = [
    {
        name: 'open_url',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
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
        tier: 1,
        execution: 'sync',
        safety: 'safe',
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
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Launch a desktop application (whatsapp, chrome, edge, notepad, calculator, vscode, terminal, explorer, spotify).',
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
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Type or paste text into the currently focused field/form immediately.',
        parameters: {
            type: 'OBJECT',
            properties: {
                text: { type: 'STRING', description: 'The text to type or paste' },
                pressEnter: { type: 'BOOLEAN', description: 'Optional: press Enter after typing' }
            },
            required: ['text']
        }
    },
    {
        name: 'write_note',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Opens Notepad and pastes the provided text once Notepad is ready.',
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
        tier: 1,
        execution: 'background',
        safety: 'safe',
        description: 'Scaffold a new coding project folder with README and open it in VS Code (runs in background).',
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
        tier: 1,
        execution: 'background',
        safety: 'confirm',
        description: 'Read, write, list, or create directories inside allowed user directories (writes require confirmation).',
        parameters: {
            type: 'OBJECT',
            properties: {
                operation: { type: 'STRING', description: 'read, write, list, or mkdir' },
                path: { type: 'STRING', description: 'Target file path' },
                content: { type: 'STRING', description: 'Content when writing' }
            },
            required: ['operation', 'path']
        }
    },
    {
        name: 'run_shell',
        tier: 1,
        execution: 'background',
        safety: 'confirm',
        description: 'Run a terminal command in the background (requires user confirmation).',
        parameters: {
            type: 'OBJECT',
            properties: {
                command: { type: 'STRING', description: 'Shell command to execute' },
                cwd: { type: 'STRING', description: 'Optional working directory' }
            },
            required: ['command']
        }
    },
    {
        name: 'browser_task',
        tier: 2,
        execution: 'background',
        safety: 'safe',
        description: 'Automate a website in an isolated Playwright browser window without touching the user mouse.',
        parameters: {
            type: 'OBJECT',
            properties: {
                action: { type: 'STRING', description: 'navigate, get_text, click_text, fill, search_google, or close' },
                url: { type: 'STRING', description: 'URL for navigate action' },
                selector: { type: 'STRING', description: 'CSS selector for fill action' },
                text: { type: 'STRING', description: 'Visible text to click or input text for fill/search_google' }
            },
            required: ['action']
        }
    },
    {
        name: 'memory_save',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Save a useful personal fact or note to long-term memory.',
        parameters: {
            type: 'OBJECT',
            properties: {
                key: { type: 'STRING', description: 'Optional short profile key (e.g. name, preferred_editor)' },
                text: { type: 'STRING', description: 'Fact or note to remember' }
            },
            required: ['text']
        }
    },
    {
        name: 'memory_search',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Search saved personal facts and long-term memories by meaning or keyword.',
        parameters: {
            type: 'OBJECT',
            properties: {
                query: { type: 'STRING', description: 'What to look up in memory' }
            },
            required: ['query']
        }
    },
    {
        name: 'list_tasks',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'List recent background automation tasks and their statuses.',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    },
    {
        name: 'capture_screen',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Capture ONE single screenshot right now to see what is on the user screen (no popup needed). Use this for quick checks.',
        parameters: {
            type: 'OBJECT',
            properties: {
                reason: { type: 'STRING', description: 'Short reason for checking the screen' }
            }
        }
    },
    {
        name: 'press_key',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Press a key or hotkey combo immediately (e.g. ctrl+w to close tab, ctrl+t new tab, ctrl+tab switch tab, alt+f4 close window, enter, tab, escape).',
        parameters: {
            type: 'OBJECT',
            properties: {
                key: { type: 'STRING', description: 'Key or combo such as ctrl+w, ctrl+t, ctrl+shift+t, alt+f4, enter, tab, escape' },
                repeat: { type: 'NUMBER', description: 'Optional repeat count (1-10), e.g. 3 to close 3 tabs' }
            },
            required: ['key']
        }
    },
    {
        name: 'click_at',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Move mouse smoothly and click on the screen like a human user. Coordinates x/y are normalized 0-1000 (0,0 top-left, 1000,1000 bottom-right).',
        parameters: {
            type: 'OBJECT',
            properties: {
                x: { type: 'NUMBER', description: 'Normalized X coordinate (0-1000). Omit to click current position.' },
                y: { type: 'NUMBER', description: 'Normalized Y coordinate (0-1000). Omit to click current position.' },
                button: { type: 'STRING', description: 'left, right, or middle (default left)' },
                double: { type: 'BOOLEAN', description: 'True for double-click' }
            }
        }
    },
    {
        name: 'drag_and_drop',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Smoothly drag and drop an element or file between two normalized 0-1000 screen coordinates.',
        parameters: {
            type: 'OBJECT',
            properties: {
                fromX: { type: 'NUMBER', description: 'Start X (0-1000)' },
                fromY: { type: 'NUMBER', description: 'Start Y (0-1000)' },
                toX: { type: 'NUMBER', description: 'Target X (0-1000)' },
                toY: { type: 'NUMBER', description: 'Target Y (0-1000)' }
            },
            required: ['fromX', 'fromY', 'toX', 'toY']
        }
    },
    {
        name: 'scroll',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Scroll the active window smoothly.',
        parameters: {
            type: 'OBJECT',
            properties: {
                direction: { type: 'STRING', description: 'up, down, left, or right' },
                amount: { type: 'NUMBER', description: 'Scroll steps (1-20, default 4)' }
            },
            required: ['direction']
        }
    },
    {
        name: 'focus_window',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Restore (if minimized) and bring an open application window to the front (e.g. Chrome, WhatsApp, Notepad, VS Code).',
        parameters: {
            type: 'OBJECT',
            properties: {
                title: { type: 'STRING', description: 'Partial window title to focus' }
            },
            required: ['title']
        }
    },
    {
        name: 'whatsapp_draft',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Open WhatsApp directly, open the specified contact chat, and type the message WITHOUT sending it. Always call this first when asked to message someone on WhatsApp, then ask the user for permission before calling whatsapp_send.',
        parameters: {
            type: 'OBJECT',
            properties: {
                contact: { type: 'STRING', description: 'Contact name to search and open in WhatsApp (e.g. Rohith)' },
                message: { type: 'STRING', description: 'Draft message text to type into the chat box (e.g. Are you free?)' }
            },
            required: ['contact', 'message']
        }
    },
    {
        name: 'whatsapp_send',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Send the currently drafted WhatsApp message. ONLY call this AFTER the user explicitly permits sending it (e.g. says yes, send it, go ahead).',
        parameters: {
            type: 'OBJECT',
            properties: {}
        }
    },
    {
        name: 'request_screen_share',
        tier: 1,
        execution: 'sync',
        safety: 'confirm',
        description: 'Request live screen sharing (continuous changed frames) for complex multi-step visual tasks. Pops up a user permission dialog.',
        parameters: {
            type: 'OBJECT',
            properties: {
                action: { type: 'STRING', description: 'start or stop' },
                reason: { type: 'STRING', description: 'Short explanation of why live screen sharing is needed' }
            },
            required: ['action']
        }
    }
];

function getAllTools() {
    return TOOLS.map((t) => ({ ...t }));
}

function getTool(name) {
    return TOOLS.find((t) => t.name === name) || null;
}

function isBackgroundTool(name) {
    const tool = getTool(name);
    return Boolean(tool && tool.execution === 'background');
}

function requiresConfirmation(name) {
    const tool = getTool(name);
    return Boolean(tool && tool.safety === 'confirm');
}

function getGeminiDeclarations() {
    return TOOLS.map(({ name, description, parameters }) => ({
        name,
        description,
        parameters
    }));
}

module.exports = {
    TOOLS,
    getAllTools,
    getTool,
    isBackgroundTool,
    requiresConfirmation,
    getGeminiDeclarations
};
