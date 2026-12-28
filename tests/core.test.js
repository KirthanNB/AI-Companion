const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');

const apiConfig = require('../config/apiConfig');
const { isAllowedPath, isSensitivePath, handleFileAction } = require('../src/tools/files');
const { isDangerousCommand, truncateOutput, handleShellAction } = require('../src/tools/shell');

test('apiConfig exposes single Gemini Live brain and balanced VAD config', () => {
    assert.equal(typeof apiConfig.LIVE_MODEL, 'string');
    assert.ok(apiConfig.LIVE_MODEL.length > 0);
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
