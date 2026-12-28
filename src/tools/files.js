const fs = require('fs');
const path = require('path');
const os = require('os');

// Explicitly blocked sensitive path segments / filenames
const BLOCKED_PATTERNS = [
    /(^|[\\/])\.env(\..+)?$/i,
    /(^|[\\/])user-credentials\.json$/i,
    /(^|[\\/])\.ssh([\\/]|$)/i,
    /(^|[\\/])id_rsa/i,
    /(^|[\\/])\.git[\\/]config$/i,
    /(^|[\\/])credentials\.json$/i
];

function getAllowedRoots() {
    const home = os.homedir();
    const roots = [
        process.cwd(),
        path.join(home, 'Desktop'),
        path.join(home, 'Documents'),
        path.join(home, 'Downloads'),
        path.join(home, 'AI-Companion-Projects')
    ];
    if (process.env.PROJECTS_DIR) roots.push(process.env.PROJECTS_DIR);
    return roots.map(r => path.resolve(r));
}

function isSensitivePath(resolvedPath) {
    return BLOCKED_PATTERNS.some(re => re.test(resolvedPath));
}

function isAllowedPath(targetPath) {
    const resolved = path.resolve(String(targetPath || ''));
    if (isSensitivePath(resolved)) {
        return { allowed: false, resolved, reason: 'Access to sensitive file is blocked.' };
    }
    const roots = getAllowedRoots();
    const inAllowedRoot = roots.some(root => {
        const rel = path.relative(root, resolved);
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    });
    if (!inAllowedRoot) {
        return { allowed: false, resolved, reason: 'Path is outside allowed user directories.' };
    }
    return { allowed: true, resolved };
}

async function handleFileAction(action) {
    const op = String(action?.operation || '').toLowerCase();
    const rawPath = String(action?.path || '').trim();
    if (!rawPath) return 'Error: Missing file path';

    const check = isAllowedPath(rawPath);
    if (!check.allowed) {
        return `Blocked: ${check.reason}`;
    }
    const fullPath = check.resolved;
    console.log(`📂 File Action: ${op} -> ${fullPath}`);

    try {
        if (op === 'write') {
            const dir = path.dirname(fullPath);
            await fs.promises.mkdir(dir, { recursive: true });
            await fs.promises.writeFile(fullPath, String(action.content ?? ''), 'utf8');
            return `Written to ${fullPath}`;
        }

        if (op === 'read') {
            const data = await fs.promises.readFile(fullPath, 'utf8');
            return data.length > 8000 ? data.slice(0, 8000) + '\n...[truncated]' : data;
        }

        if (op === 'list') {
            const files = await fs.promises.readdir(fullPath);
            return JSON.stringify(files);
        }

        if (op === 'mkdir') {
            await fs.promises.mkdir(fullPath, { recursive: true });
            return `Created directory ${fullPath}`;
        }

        return 'Unknown file operation';
    } catch (error) {
        return `File Operation Failed: ${error.message}`;
    }
}

module.exports = { handleFileAction, isAllowedPath, isSensitivePath };
