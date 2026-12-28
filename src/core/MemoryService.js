// src/core/MemoryService.js
// Lightweight local memory store (profile key-values + searchable memories with optional Gemini embeddings).

const fs = require('fs');
const path = require('path');

const DEFAULT_EMBEDDING_MODEL = process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-001';

function cosineSimilarity(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length === 0 || a.length !== b.length) {
        return 0;
    }
    let dot = 0;
    let magA = 0;
    let magB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        magA += a[i] * a[i];
        magB += b[i] * b[i];
    }
    if (magA === 0 || magB === 0) return 0;
    return dot / (Math.sqrt(magA) * Math.sqrt(magB));
}

function keywordScore(query, text) {
    const qTerms = String(query || '')
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length > 1);
    if (qTerms.length === 0) return 0;
    const target = String(text || '').toLowerCase();
    let hits = 0;
    for (const term of qTerms) {
        if (target.includes(term)) hits++;
    }
    return hits / qTerms.length;
}

class MemoryService {
    constructor({ filePath, apiKey = null, embeddingModel = DEFAULT_EMBEDDING_MODEL, maxMemories = 200 } = {}) {
        this.filePath = filePath;
        this.apiKey = apiKey;
        this.embeddingModel = embeddingModel;
        this.maxMemories = maxMemories;
        this.data = { profile: {}, memories: [] };
        this._load();
    }

    setApiKey(apiKey) {
        this.apiKey = apiKey;
    }

    _load() {
        if (!this.filePath || !fs.existsSync(this.filePath)) return;
        try {
            const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
            this.data = {
                profile: raw.profile && typeof raw.profile === 'object' ? raw.profile : {},
                memories: Array.isArray(raw.memories) ? raw.memories : []
            };
        } catch (err) {
            console.warn('[MemoryService] Failed to load memory file:', err.message);
        }
    }

    _save() {
        if (!this.filePath) return;
        try {
            const dir = path.dirname(this.filePath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
        } catch (err) {
            console.warn('[MemoryService] Failed to save memory file:', err.message);
        }
    }

    async _embed(text) {
        if (!this.apiKey || typeof fetch !== 'function') return null;
        try {
            const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.embeddingModel}:embedContent?key=${this.apiKey}`;
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    model: `models/${this.embeddingModel}`,
                    content: { parts: [{ text: String(text || '') }] }
                })
            });
            if (!res.ok) return null;
            const json = await res.json();
            return Array.isArray(json?.embedding?.values) ? json.embedding.values : null;
        } catch {
            return null;
        }
    }

    setProfile(key, value) {
        const cleanKey = String(key || '').trim();
        const cleanVal = String(value || '').trim();
        if (!cleanKey) return null;
        this.data.profile[cleanKey] = cleanVal;
        this._save();
        return { key: cleanKey, value: cleanVal };
    }

    getProfile() {
        return { ...this.data.profile };
    }

    async addMemory({ text, key = null, tags = [] } = {}) {
        const cleanText = String(text || '').trim();
        if (!cleanText) return { saved: false, reason: 'Empty memory text.' };

        if (key) {
            this.setProfile(key, cleanText);
        }

        // Deduplicate exact matches
        const existing = this.data.memories.find(
            (m) => m.text.toLowerCase() === cleanText.toLowerCase()
        );
        if (existing) {
            existing.updatedAt = Date.now();
            this._save();
            return { saved: true, id: existing.id, deduplicated: true };
        }

        const embedding = await this._embed(cleanText);
        const entry = {
            id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            text: cleanText,
            tags: Array.isArray(tags) ? tags : [],
            embedding,
            createdAt: Date.now(),
            updatedAt: Date.now()
        };

        this.data.memories.push(entry);
        if (this.data.memories.length > this.maxMemories) {
            this.data.memories = this.data.memories.slice(-this.maxMemories);
        }
        this._save();
        return { saved: true, id: entry.id, vectorized: Boolean(embedding) };
    }

    async search(query, { topK = 3 } = {}) {
        const cleanQuery = String(query || '').trim();
        if (!cleanQuery || this.data.memories.length === 0) return [];

        const hasVectors = this.data.memories.some((m) => Array.isArray(m.embedding));
        const queryVector = hasVectors ? await this._embed(cleanQuery) : null;

        const scored = this.data.memories.map((m) => {
            const vecScore = queryVector && m.embedding ? cosineSimilarity(queryVector, m.embedding) : 0;
            const kwScore = keywordScore(cleanQuery, m.text);
            const score = queryVector && m.embedding ? (vecScore * 0.75 + kwScore * 0.25) : kwScore;
            return { id: m.id, text: m.text, tags: m.tags, score };
        });

        return scored
            .filter((item) => item.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, topK);
    }

    listRecent(limit = 5) {
        return this.data.memories
            .slice(-limit)
            .reverse()
            .map(({ id, text, tags, createdAt }) => ({ id, text, tags, createdAt }));
    }
}

module.exports = { MemoryService, cosineSimilarity, keywordScore };
