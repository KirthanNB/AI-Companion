// src/core/ToolRegistry.js
// Single source of truth for all tool definitions, execution mode, and safety level.

const { USE_PLAYWRIGHT_CDP } = require('../../config/apiConfig');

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
        name: 'open_folder',
        tier: 1,
        execution: 'background',
        safety: 'safe',
        description: 'Open a user folder in File Explorer using smart local lookup (handles downloads, documents, desktop, or custom names like Rohith). Reuses an open Explorer window in a new tab by default unless newWindow=true.',
        parameters: {
            type: 'OBJECT',
            properties: {
                folder: { type: 'STRING', description: 'Folder name (e.g. downloads, documents, Rohith) or absolute path' },
                newWindow: { type: 'BOOLEAN', description: 'Set true ONLY if the user explicitly asked for a new window' },
                inNewTab: { type: 'BOOLEAN', description: 'Optional override for opening inside a new tab' }
            },
            required: ['folder']
        }
    },
    {
        name: 'switch_tab',
        tier: 1,
        execution: 'background',
        safety: 'safe',
        description: 'Switch directly to an open browser tab by partial title (e.g. "Classroom", "YouTube", "WhatsApp") using UIA TabItem lookup in ONE step — never guess ctrl+tab or ctrl+1..9.',
        parameters: {
            type: 'OBJECT',
            properties: {
                tabName: { type: 'STRING', description: 'Partial tab title to switch to' },
                windowTitle: { type: 'STRING', description: 'Optional browser window title (default Chrome)' }
            },
            required: ['tabName']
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
        description: 'Automate a website in an isolated Playwright browser using semantic Accessibility Tree refs ([ref: e1]) without touching the user mouse.',
        parameters: {
            type: 'OBJECT',
            properties: {
                action: { type: 'STRING', description: 'navigate, search_google, snapshot, click_ref, fill_ref, press_key, get_text, or close' },
                url: { type: 'STRING', description: 'URL for navigate action' },
                ref: { type: 'STRING', description: 'Element ref ID from snapshot (e.g. e1) for click_ref / fill_ref' },
                text: { type: 'STRING', description: 'Text for fill_ref or search_google' },
                key: { type: 'STRING', description: 'Key name for press_key (e.g. Enter)' },
                pressEnter: { type: 'BOOLEAN', description: 'Press Enter after fill_ref' }
            },
            required: ['action']
        }
    },
    {
        name: 'desktop_ui',
        tier: 2,
        execution: 'background',
        safety: 'safe',
        description: 'Inspect or interact with the active Windows app using Windows UI Automation (Accessibility Tree refs like [ref: w1]) instead of guessing coordinates.',
        parameters: {
            type: 'OBJECT',
            properties: {
                action: { type: 'STRING', description: 'snapshot, click_ref, or fill_ref' },
                windowTitle: { type: 'STRING', description: 'Optional partial window title for snapshot' },
                ref: { type: 'STRING', description: 'Element ref ID from snapshot (e.g. w1)' },
                text: { type: 'STRING', description: 'Text for fill_ref' },
                pressEnter: { type: 'BOOLEAN', description: 'Press Enter after fill_ref' }
            },
            required: ['action']
        }
    },
    {
        name: 'run_agent_task',
        tier: 2,
        execution: 'background',
        safety: 'safe',
        description: 'Run an autonomous multi-step Observe-Think-Act-Verify task in the background using Accessibility/UIA trees (e.g. play a YouTube video, fill a form, message someone on WhatsApp). Automatically escalates to screen share if semantic UI IDs are missing.',
        parameters: {
            type: 'OBJECT',
            properties: {
                goal: { type: 'STRING', description: 'Clear user goal to accomplish' },
                mode: { type: 'STRING', description: 'browser or desktop' },
                windowTitle: { type: 'STRING', description: 'Optional target desktop window title' }
            },
            required: ['goal', 'mode']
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
        name: 'ui_list',
        tier: 1,
        execution: 'background',
        safety: 'safe',
        description: 'Inspect interactive buttons, inputs, tabs, and links via Windows UI Automation API (returns exact names and control types — always prefer this over guessing screenshot coordinates).',
        parameters: {
            type: 'OBJECT',
            properties: {
                windowTitle: { type: 'STRING', description: 'Optional partial window title (defaults to active foreground window)' },
                maxElements: { type: 'NUMBER', description: 'Max controls to return (default 50)' }
            }
        }
    },
    {
        name: 'ui_click',
        tier: 1,
        execution: 'background',
        safety: 'safe',
        description: 'Click/invoke a button, link, menu item, tab, or checkbox directly by NAME via Windows UI Automation API (exact, never misses). Falls back to exact control bounds if no API pattern exists.',
        parameters: {
            type: 'OBJECT',
            properties: {
                name: { type: 'STRING', description: 'Exact or partial visible name / AutomationId of the control' },
                controlType: { type: 'STRING', description: 'Optional type: Button, TabItem, Hyperlink, MenuItem, CheckBox, RadioButton, ListItem' },
                windowTitle: { type: 'STRING', description: 'Optional partial window title' }
            },
            required: ['name']
        }
    },
    {
        name: 'ui_fill',
        tier: 1,
        execution: 'background',
        safety: 'safe',
        description: 'Fill a text field, search box, or form input directly by NAME via Windows UI Automation ValuePattern API (exact, instant). Falls back to exact control bounds + paste.',
        parameters: {
            type: 'OBJECT',
            properties: {
                name: { type: 'STRING', description: 'Exact or partial label/name of the input field (optional if only one field)' },
                value: { type: 'STRING', description: 'Text to place into the field' },
                windowTitle: { type: 'STRING', description: 'Optional partial window title' },
                pressEnter: { type: 'BOOLEAN', description: 'Optional: press Enter after filling' }
            },
            required: ['value']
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
        name: 'execute_goal',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Hand ANY multi-step or UI goal to the batched GoalAgent reasoning loop (Observe -> Think -> Act -> Verify with live screenshots + Windows UI Automation). Use this for fast batched multi-step goals, asking the user questions mid-goal, and pausing before irreversible actions.',
        parameters: {
            type: 'OBJECT',
            properties: {
                goal: { type: 'STRING', description: 'The complete user goal in plain natural language' }
            },
            required: ['goal']
        }
    },
    {
        name: 'respond_to_goal',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Pass the user reply/permission back to the paused GoalAgent (e.g. "yes send it", "no cancel", or a missing form field value).',
        parameters: {
            type: 'OBJECT',
            properties: {
                reply: { type: 'STRING', description: 'User reply or permission answer' }
            },
            required: ['reply']
        }
    },
    {
        name: 'stop_goal',
        tier: 1,
        execution: 'sync',
        safety: 'safe',
        description: 'Cancel the currently running autonomous goal immediately.',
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
    return TOOLS
        .filter((t) => USE_PLAYWRIGHT_CDP || t.name !== 'browser_task')
        .map(({ name, description, parameters }) => ({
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
