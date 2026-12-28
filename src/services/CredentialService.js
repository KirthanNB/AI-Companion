const Store = require('electron-store');
const path = require('path');
const { safeStorage } = require('electron');
// Explicit path for production (.env is in app root, CredentialService is in src/services/)
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const { DEFAULT_VOICE } = require('../../config/apiConfig');

const ENCRYPTED_PREFIX = 'enc:v1:';

function encryptSecret(value) {
    if (!value) return value;
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
        return ENCRYPTED_PREFIX + safeStorage.encryptString(value).toString('base64');
    }
    console.warn('safeStorage unavailable; refusing to persist unencrypted API key.');
    return null;
}

function decryptSecret(value) {
    if (!value || typeof value !== 'string') return null;
    if (!value.startsWith(ENCRYPTED_PREFIX)) return null;
    try {
        if (safeStorage && safeStorage.isEncryptionAvailable()) {
            const buf = Buffer.from(value.slice(ENCRYPTED_PREFIX.length), 'base64');
            return safeStorage.decryptString(buf);
        }
    } catch (err) {
        console.warn('safeStorage decryption failed:', err.message);
    }
    return null;
}

class CredentialService {
    constructor() {
        // No hardcoded encryption key — rely strictly on OS-backed Electron safeStorage
        this.store = new Store({
            name: 'user-credentials'
        });
    }

    /**
     * Initialize credentials.
     * Precedence: .env key takes priority unless the user explicitly saved a custom override in Settings.
     */
    async loadCredentials() {
        const storedRaw = this.store.get('google_api_key');
        const userOverride = !!this.store.get('user_key_override');
        const storedKey = decryptSecret(storedRaw);
        const envGemini = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;

        let geminiKey = null;
        let usingDefaultGemini = false;

        if (userOverride && storedKey) {
            geminiKey = storedKey;
        } else if (envGemini) {
            geminiKey = envGemini;
            usingDefaultGemini = true;
            // Clear stale stored override if .env is active
            if (storedRaw && !userOverride) {
                this.store.delete('google_api_key');
            }
        } else if (storedKey) {
            geminiKey = storedKey;
        }

        if (geminiKey) {
            process.env.GOOGLE_API_KEY = geminiKey;
            process.env.GEMINI_API_KEY = geminiKey;
        }

        const geminiVoice = this.store.get('gemini_voice_name') || DEFAULT_VOICE;
        process.env.GEMINI_VOICE_NAME = geminiVoice;

        return {
            geminiKey,
            usingDefaultGemini,
            geminiVoice,
            isComplete: !!geminiKey
        };
    }

    saveCredentials({ geminiKey, geminiVoice }) {
        if (geminiKey) {
            const encrypted = encryptSecret(geminiKey);
            if (encrypted) {
                this.store.set('google_api_key', encrypted);
                this.store.set('user_key_override', true);
                process.env.GOOGLE_API_KEY = geminiKey;
                process.env.GEMINI_API_KEY = geminiKey;
            }
        } else if (geminiKey === '') {
            this.store.delete('google_api_key');
            this.store.set('user_key_override', false);
        }

        if (geminiVoice) {
            this.store.set('gemini_voice_name', geminiVoice);
            process.env.GEMINI_VOICE_NAME = geminiVoice;
        }
    }

    clearCredentials() {
        this.store.delete('google_api_key');
        this.store.delete('user_key_override');
        this.store.delete('gemini_voice_name');
    }
}

module.exports = new CredentialService();
