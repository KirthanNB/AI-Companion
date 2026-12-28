// config/apiConfig.js
// Single source of truth for AI Companion's Gemini Live brain.
// Override any setting via environment variables in .env.

module.exports = {
    // Primary realtime audio + vision + tool-calling brain (WebSocket BidiGenerateContent)
    LIVE_MODEL:
        process.env.GEMINI_LIVE_MODEL ||
        'gemini-2.5-flash-native-audio-preview-12-2025',

    // Default voice persona for Gemini Live
    DEFAULT_VOICE: process.env.GEMINI_VOICE_NAME || 'Puck',

    // Max timestamped vision snapshots retained on disk when DEBUG_VISION=true
    MAX_VISION_FILES: 20,

    // Voice Activity Detection tuning (override via .env if you want faster/slower turns)
    VAD_CONFIG: {
        startSensitivity: process.env.GEMINI_VAD_START || 'START_SENSITIVITY_MEDIUM',
        endSensitivity: process.env.GEMINI_VAD_END || 'END_SENSITIVITY_HIGH',
        prefixPaddingMs: Number(process.env.GEMINI_VAD_PREFIX_MS) || 80,
        silenceDurationMs: Number(process.env.GEMINI_VAD_SILENCE_MS) || 350,
    },
};
