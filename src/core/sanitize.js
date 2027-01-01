// src/core/sanitize.js
// Strips leaked model thought/control tokens (e.g. <ctrl94>thought...<ctrl95>) before typing or pasting.

function sanitizeTypedText(raw) {
    return String(raw || '')
        .replace(/<ctrl\d+>\s*thought[\s\S]*?<ctrl\d+>/gi, '')
        .replace(/<ctrl\d+>/gi, '')
        .trim();
}

module.exports = { sanitizeTypedText };
