// config/apiConfig.js
// Single source of truth for AI Companion's Gemini models.
// Override any setting via environment variables in .env.

module.exports = {
    // Primary realtime audio + vision + tool-calling brain (WebSocket BidiGenerateContent)
    LIVE_MODEL:
        process.env.GEMINI_LIVE_MODEL ||
        'gemini-live-1',

    // Optional background/extra-work models (planning, automation, summaries, multi-step tasks)
    // Benchmarked order: gemini-4-hydrogen (~9s) -> gemini-4-helium (~12.5s) -> gemini-helium fallback
    TASK_MODEL:
        process.env.GEMINI_TASK_MODEL ||
        'gemini-4-hydrogen',

    TASK_MODEL_PRIORITIES: [
        process.env.GEMINI_TASK_MODEL || 'gemini-4-hydrogen',
        'gemini-4-helium',
        'gemini-helium',
    ],

    // Default voice persona for Gemini Live (Female, Expressive)
    DEFAULT_VOICE: process.env.GEMINI_VOICE_NAME || 'Aoede',

    // Default false: use unified Freefall-style Windows UIA on the user's real Chrome & apps.
    // Set USE_PLAYWRIGHT_CDP=true in .env to re-enable Playwright/CDP browser automation.
    USE_PLAYWRIGHT_CDP: process.env.USE_PLAYWRIGHT_CDP === 'true',

    // Dry-run preview mode: logs/returns intended actions without clicking, typing, or running commands
    DRY_RUN: process.env.DRY_RUN === 'true',

    // Privacy guard: redact/skip screenshots if a password manager window is visible
    REDACT_PASSWORD_MANAGERS: process.env.REDACT_PASSWORD_MANAGERS !== 'false',

    // Max timestamped vision snapshots retained on disk when DEBUG_VISION=true
    MAX_VISION_FILES: 20,

    // Voice Activity Detection tuning (override via .env if you want faster/slower turns)
    // Valid values: START_SENSITIVITY_HIGH | START_SENSITIVITY_LOW, END_SENSITIVITY_HIGH | END_SENSITIVITY_LOW
    VAD_CONFIG: {
        startSensitivity: process.env.GEMINI_VAD_START || 'START_SENSITIVITY_HIGH',
        endSensitivity: process.env.GEMINI_VAD_END || 'END_SENSITIVITY_HIGH',
        prefixPaddingMs: Number(process.env.GEMINI_VAD_PREFIX_MS) || 80,
        silenceDurationMs: Number(process.env.GEMINI_VAD_SILENCE_MS) || 350,
    },
};
