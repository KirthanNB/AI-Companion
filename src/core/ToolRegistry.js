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
        tier: 1,
        execution: 'sync',
        safety: 'safe',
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
