const { desktopCapturer } = require('electron');

// Password manager apps to redact/avoid capturing (Freefall privacy rule)
const PASSWORD_MANAGER_KEYWORDS = [
    '1password',
    'bitwarden',
    'keepassxc',
    'keepass',
    'dashlane',
    'lastpass',
    'proton pass',
    'credential manager'
];

function isPasswordManagerTitle(title) {
    const lower = String(title || '').toLowerCase();
    return PASSWORD_MANAGER_KEYWORDS.some((kw) => lower.includes(kw));
}

/**
 * Compute a lightweight grayscale fingerprint from an Electron NativeImage.
 * Avoids naive base64-length comparisons that miss layout changes.
 * @param {Electron.NativeImage} image
 * @returns {Uint8Array}
 */
function computeFingerprint(image) {
    const tiny = image.resize({ width: 32, height: 18, quality: 'good' });
    const bitmap = tiny.toBitmap(); // BGRA bytes
    const pixels = 32 * 18;
    const gray = new Uint8Array(pixels);
    for (let i = 0; i < pixels; i++) {
        const offset = i * 4;
        const b = bitmap[offset];
        const g = bitmap[offset + 1];
        const r = bitmap[offset + 2];
        gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }
    return gray;
}

/**
 * Calculate normalized mean absolute difference (0.0 to 1.0) between two fingerprints.
 * @param {Uint8Array|null} fp1
 * @param {Uint8Array|null} fp2
 * @returns {number}
 */
function fingerprintDiff(fp1, fp2) {
    if (!fp1 || !fp2 || fp1.length !== fp2.length) return 1.0;
    let total = 0;
    for (let i = 0; i < fp1.length; i++) {
        total += Math.abs(fp1[i] - fp2[i]);
    }
    return total / (fp1.length * 255);
}

function findPasswordManagerWindow(sources = []) {
    for (const src of sources) {
        if (src && isPasswordManagerTitle(src.name)) {
            return src.name;
        }
    }
    return null;
}

/**
 * Captures the primary screen (or a specific target window in Private mode).
 * Automatically skips capture when a password manager window is visible if redactPasswordManagers is true.
 */
async function captureScreen({
    base64 = true,
    width = 1280,
    height = 720,
    format = 'jpeg',
    quality = 75,
    includeFingerprint = false,
    targetWindowTitle = '',
    redactPasswordManagers = process.env.REDACT_PASSWORD_MANAGERS !== 'false'
} = {}) {
    try {
        const types = targetWindowTitle || redactPasswordManagers ? ['window', 'screen'] : ['screen'];
        const sources = await desktopCapturer.getSources({
            types,
            thumbnailSize: { width, height }
        });

        const windowSources = sources.filter((s) => s.id && s.id.startsWith('window:'));
        if (redactPasswordManagers) {
            const pmTitle = findPasswordManagerWindow(windowSources);
            if (pmTitle) {
                console.warn(`[ScreenObserver] Redacted capture: password manager visible ("${pmTitle}")`);
                if (includeFingerprint) {
                    return { data: null, mimeType: 'image/jpeg', fingerprint: null, redacted: true, reason: `Password manager visible: ${pmTitle}` };
                }
                return null;
            }
        }

        let primarySource = null;
        if (targetWindowTitle) {
            const q = String(targetWindowTitle).toLowerCase();
            primarySource = windowSources.find((s) => String(s.name || '').toLowerCase().includes(q)) || null;
        }
        if (!primarySource) {
            primarySource = sources.find((s) => s.id && s.id.startsWith('screen:')) || sources[0];
        }
        if (!primarySource) throw new Error("No screen source found.");

        const isPng = format === 'png';
        const mimeType = isPng ? 'image/png' : 'image/jpeg';
        const buffer = isPng
            ? primarySource.thumbnail.toPNG()
            : primarySource.thumbnail.toJPEG(quality);

        const data = base64 ? buffer.toString('base64') : buffer;

        if (includeFingerprint) {
            return {
                data,
                mimeType,
                fingerprint: computeFingerprint(primarySource.thumbnail)
            };
        }

        return data;
    } catch (error) {
        console.error("Screen capture failed:", error);
        throw error;
    }
}

module.exports = { captureScreen, computeFingerprint, fingerprintDiff, isPasswordManagerTitle, findPasswordManagerWindow, PASSWORD_MANAGER_KEYWORDS };
