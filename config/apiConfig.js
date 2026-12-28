// config/apiConfig.js
// Centralized Gemini model configuration (single source of truth).
// Override any of these via environment variables in .env if needed.

const DEFAULT_MODEL = process.env.GEMINI_MODEL || 'gemini-helium';

module.exports = {
    // Single default brain used across chat, vision, and desktop automation
    DEFAULT_MODEL,

    // Primary chat / text model used by renderer.js
    CHAT_MODEL: process.env.GEMINI_CHAT_MODEL || DEFAULT_MODEL,

    // Ordered fallback list for model discovery in renderer.js
    CHAT_MODEL_PRIORITIES: [
        process.env.GEMINI_CHAT_MODEL || DEFAULT_MODEL,
        'gemini-4-helium',
        'gemini-3.8-flash',
        'gemini-2.5-flash',
    ],

    // Ordered fallback list used by AutomationAgent.js
    AGENT_MODELS: [
        process.env.GEMINI_AGENT_MODEL || DEFAULT_MODEL,
        'gemini-4-helium',
        'gemini-3.8-flash',
        'gemini-2.5-flash',
    ],

    // Realtime audio model used by GeminiLiveService.js (WebSocket BidiGenerateContent)
    LIVE_MODEL:
        process.env.GEMINI_LIVE_MODEL ||
        'gemini-2.5-flash-native-audio-preview-12-2025',

    // Default voice name for Gemini Live
    DEFAULT_VOICE: process.env.GEMINI_VOICE_NAME || 'Puck',

    // Max timestamped vision snapshots retained on disk
    MAX_VISION_FILES: 20,
};
