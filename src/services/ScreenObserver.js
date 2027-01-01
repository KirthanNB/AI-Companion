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

/**
 * Captures the primary screen and returns a base64 encoded image, Buffer, or { data, fingerprint, mimeType }.
 * @param {Object} options
 * @param {boolean} options.base64 - If true, returns base64 string. Default true.
 * @param {number} options.width - Thumbnail width. Default 1280.
 * @param {number} options.height - Thumbnail height. Default 720.
 * @param {'jpeg'|'png'} options.format - Image format. Default 'jpeg'.
 * @param {number} options.quality - JPEG quality (0-100). Default 75.
 * @param {boolean} options.includeFingerprint - Return object with pixel fingerprint for deduplication.
 * @returns {Promise<string|Buffer|{data: string|Buffer, fingerprint: Uint8Array, mimeType: string}>}
 */
async function captureScreen({
    base64 = true,
    width = 1280,
    height = 720,
    format = 'jpeg',
    quality = 75,
    includeFingerprint = false
} = {}) {
    try {
        const sources = await desktopCapturer.getSources({
            types: ['screen'],
            thumbnailSize: { width, height }
        });

        const primarySource = sources[0]; // Assuming primary screen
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

module.exports = { captureScreen, computeFingerprint, fingerprintDiff, isPasswordManagerTitle, PASSWORD_MANAGER_KEYWORDS };
