// src/core/PermissionService.js
// Persistent permission policy manager supporting: allow_once | always_allow | deny

const fs = require('fs');
const path = require('path');

class PermissionService {
    constructor({ filePath = null } = {}) {
        this.filePath = filePath;
        this.policies = {}; // capability -> 'always_allow' | 'deny'
        this._load();
    }

    _load() {
        if (!this.filePath || !fs.existsSync(this.filePath)) return;
        try {
            const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
            if (raw && typeof raw === 'object') {
                this.policies = raw;
            }
        } catch (err) {
            console.warn('[PermissionService] Failed to load policies:', err.message);
        }
    }

    _save() {
        if (!this.filePath) return;
        try {
            const dir = path.dirname(this.filePath);
            if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(this.filePath, JSON.stringify(this.policies, null, 2), 'utf8');
        } catch (err) {
            console.warn('[PermissionService] Failed to save policies:', err.message);
        }
    }

    getPolicy(capability) {
        return this.policies[capability] || 'ask';
    }

    setPolicy(capability, policy) {
        if (policy === 'always_allow' || policy === 'deny') {
            this.policies[capability] = policy;
            this._save();
        } else {
            delete this.policies[capability];
            this._save();
        }
    }

    resetAll() {
        this.policies = {};
        this._save();
    }

    /**
     * Resolve permission for a capability.
     * promptFn should return 'allow_once' | 'always_allow' | 'deny'.
     */
    async check(capability, detail, promptFn) {
        const current = this.getPolicy(capability);
        if (current === 'always_allow') return true;
        if (current === 'deny') return false;
        if (typeof promptFn !== 'function') return false;

        const choice = await promptFn({ capability, detail });
        if (choice === 'always_allow') {
            this.setPolicy(capability, 'always_allow');
            return true;
        }
        if (choice === 'allow_once') {
            return true;
        }
        return false;
    }

    listPolicies() {
        return { ...this.policies };
    }
}

module.exports = PermissionService;
