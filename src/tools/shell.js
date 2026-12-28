const { exec } = require('child_process');

const MAX_OUTPUT_CHARS = 2000;
const COMMAND_TIMEOUT_MS = 15000;

const DANGEROUS_PATTERNS = [
    /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive)\b/i,
    /\bdel\s+.*\/[sq]/i,
    /\brd\s+.*\/s/i,
    /\bformat\s+[a-z]:/i,
    /\bshutdown\b/i,
    /\breg\s+delete\b/i,
    /\bencodedcommand\b/i,
    /\b(curl|wget)\b.*\|\s*(sh|bash|powershell|iex)/i,
    /\binvoke-expression\b|\biex\s*\(/i,
    /\bremove-item\b.*-recurse/i
];

function isDangerousCommand(command) {
    const cmd = String(command || '').trim();
    return DANGEROUS_PATTERNS.some(re => re.test(cmd));
}

function truncateOutput(text) {
    const s = String(text || '').trim();
    if (s.length <= MAX_OUTPUT_CHARS) return s;
    return s.slice(0, MAX_OUTPUT_CHARS) + '\n...[truncated]';
}

async function handleShellAction(action) {
    const command = String(action?.command || '').trim();
    if (!command) return 'Error: Empty shell command';

    if (isDangerousCommand(command) && !action?.confirmed) {
        return `Blocked potentially destructive command: ${command}`;
    }

    console.log(`💻 Shell Command: ${command} in ${action.cwd || 'default'}`);

    return new Promise((resolve) => {
        exec(
            command,
            {
                cwd: action.cwd || undefined,
                timeout: COMMAND_TIMEOUT_MS,
                maxBuffer: 256 * 1024,
                windowsHide: true
            },
            (error, stdout, stderr) => {
                if (error && error.killed) {
                    resolve(`Command timed out after ${COMMAND_TIMEOUT_MS / 1000}s`);
                    return;
                }
                const combined = stdout || stderr || (error ? error.message : 'Command executed (no output)');
                resolve(truncateOutput(combined));
            }
        );
    });
}

module.exports = { handleShellAction, isDangerousCommand, truncateOutput };
