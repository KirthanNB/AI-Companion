// src/core/ContextBuilder.js
// Builds a compact, low-token context block from MemoryService for system prompts.

async function buildMemoryContext(memoryService, { query = null, maxMemories = 3, maxChars = 800 } = {}) {
    if (!memoryService) return '';

    const sections = [];

    const profile = memoryService.getProfile();
    const profileEntries = Object.entries(profile).slice(0, 12);
    if (profileEntries.length > 0) {
        const lines = profileEntries.map(([k, v]) => `- ${k}: ${v}`);
        sections.push(`User profile:\n${lines.join('\n')}`);
    }

    const memories = query
        ? await memoryService.search(query, { topK: maxMemories })
        : memoryService.listRecent(maxMemories);

    if (memories.length > 0) {
        const lines = memories.map((m) => `- ${m.text}`);
        sections.push(`Relevant memories:\n${lines.join('\n')}`);
    }

    const combined = sections.join('\n\n').trim();
    if (combined.length > maxChars) {
        return combined.slice(0, maxChars - 3) + '...';
    }
    return combined;
}

module.exports = { buildMemoryContext };
