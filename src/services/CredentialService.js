const Store = require('electron-store');
const path = require('path');
const { safeStorage } = require('electron');
// Explicit path for production (.env is in app root, CredentialService is in src/services/)
require('dotenv').config({ path: path.join(__dirname, '../../.env') });
const { DEFAULT_VOICE } = require('../../config/apiConfig');

const ENCRYPTED_PREFIX = 'enc:v1:';

function encryptSecret(value) {
    if (!value) return value;
    try {
        if (safeStorage && safeStorage.isEncryptionAvailable()) {
            return ENCRYPTED_PREFIX + safeStorage.encryptString(value).toString('base64');
        }
    } catch (err) {
        console.warn('safeStorage encryption unavailable, falling back to store:', err.message);
    }
    return value;
}

function decryptSecret(value) {
    if (!value || typeof value !== 'string') return value;
    if (!value.startsWith(ENCRYPTED_PREFIX)) return value;
    try {
        if (safeStorage && safeStorage.isEncryptionAvailable()) {
            const buf = Buffer.from(value.slice(ENCRYPTED_PREFIX.length), 'base64');
            return safeStorage.decryptString(buf);
        }
    } catch (err) {
        console.warn('safeStorage decryption failed:', err.message);
        return null;
    }
    return null;
}

class CredentialService {
    constructor() {
        this.store = new Store({
            encryptionKey: 'ai-companion-secure-storage', // Legacy fallback obfuscation
            name: 'user-credentials'
        });
    }

    /**
     * Initialize credentials from store (preferred) or .env fallback
     */
    async loadCredentials() {
        // 1. Try to load from Store first (supports safeStorage + legacy plaintext)
        const storedRaw = this.store.get('google_api_key');
        let geminiKey = decryptSecret(storedRaw);

        // Migrate legacy plaintext/obfuscated stored key to safeStorage when available
        if (storedRaw && !String(storedRaw).startsWith(ENCRYPTED_PREFIX) && geminiKey) {
            this.store.set('google_api_key', encryptSecret(geminiKey));
        }

        // 2. Fallback to process.env
        const envGemini = process.env.GOOGLE_API_KEY || process.env.GEMINI_API_KEY;

        // --- GEMINI LOGIC ---
        let usingDefaultGemini = false;
        if (geminiKey && geminiKey === envGemini) {
            usingDefaultGemini = true;
            this.store.delete('google_api_key');
            geminiKey = envGemini;
        } else if (!geminiKey && envGemini) {
            geminiKey = envGemini;
            usingDefaultGemini = true;
        }

        // 3. Inject back into process.env so the rest of the app works seamlessly
        if (geminiKey) {
            process.env.GOOGLE_API_KEY = geminiKey;
            process.env.GEMINI_API_KEY = geminiKey;
        }

        // --- VOICE LOGIC ---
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
        if (geminiKey) this.store.set('google_api_key', encryptSecret(geminiKey));
        else if (geminiKey === '') this.store.delete('google_api_key');

        if (geminiVoice) this.store.set('gemini_voice_name', geminiVoice);

        // Update current session
        if (geminiKey) {
            process.env.GOOGLE_API_KEY = geminiKey;
            process.env.GEMINI_API_KEY = geminiKey;
        }
        if (geminiVoice) {
            process.env.GEMINI_VOICE_NAME = geminiVoice;
        }
    }

    clearCredentials() {
        this.store.delete('google_api_key');
        this.store.delete('gemini_voice_name');
        this.store.delete('eleven_api_key');
        this.store.delete('eleven_voice_id');
    }
}

module.exports = new CredentialService();
