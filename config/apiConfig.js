// config/apiConfig.js
// Centralized Gemini model configuration (single source of truth).
// Override any of these via environment variables in .env if needed.

module.exports = {
    // Primary chat / text model used by renderer.js
    CHAT_MODEL: process.env.GEMINI_CHAT_MODEL || 'gemini-2.5-flash',

    // Ordered fallback list for model discovery in renderer.js
    CHAT_MODEL_PRIORITIES: [
        'gemini-2.5-flash',
        'gemini-2.5-pro',
        'gemini-2.0-flash',
    ],

    // Ordered fallback list used by GameAgent.js
    AGENT_MODELS: [
        process.env.GEMINI_AGENT_MODEL || 'gemini-2.5-flash',
        'gemini-2.0-flash',
    ],

    // Realtime audio model used by GeminiLiveService.js
    LIVE_MODEL:
        process.env.GEMINI_LIVE_MODEL ||
        'gemini-2.5-flash-native-audio-preview-12-2025',

    // Default voice name for Gemini Live
    DEFAULT_VOICE: process.env.GEMINI_VOICE_NAME || 'Puck',

    // Max timestamped vision snapshots retained on disk
    MAX_VISION_FILES: 20,
};
