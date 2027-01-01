// src/core/TokenTracker.js
// Lightweight session token usage tracker for measuring AI-Companion efficiency.

class TokenTracker {
    constructor() {
        this.totalTokens = 0;
        this.totalCalls = 0;
        this.byModel = {};
    }

    record(model, tokens) {
        const count = Number(tokens) || 0;
        if (count <= 0) return;
        const key = String(model || 'unknown');
        this.totalTokens += count;
        this.totalCalls += 1;
        this.byModel[key] = (this.byModel[key] || 0) + count;
    }

    getSummary() {
        return {
            totalTokens: this.totalTokens,
            totalCalls: this.totalCalls,
            byModel: { ...this.byModel }
        };
    }

    reset() {
        this.totalTokens = 0;
        this.totalCalls = 0;
        this.byModel = {};
    }
}

const sharedTokenTracker = new TokenTracker();

module.exports = { TokenTracker, sharedTokenTracker };
