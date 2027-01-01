// src/core/KillSwitch.js
// Freefall-inspired emergency stop & human-intervention pause controller.

class KillSwitch {
    constructor({ windowMs = 1000 } = {}) {
        this.windowMs = windowMs;
        this._lastEsc = null;
        this.stopped = false;
        this.reason = null;
    }

    /**
     * Feed an Escape key-down timestamp (ms). Returns true when double-Esc triggers stop.
     */
    onEscape(nowMs = Date.now()) {
        if (this._lastEsc !== null && nowMs - this._lastEsc >= 0 && nowMs - this._lastEsc <= this.windowMs) {
            this._lastEsc = null;
            this.trigger('Esc pressed twice');
            return true;
        }
        this._lastEsc = nowMs;
        return false;
    }

    /**
     * Call when human physically moves the mouse or types during automated drive.
     */
    onHumanInput(kind = 'input') {
        this.trigger(`Human ${kind} detected`);
        return true;
    }

    trigger(reason = 'Stopped by user') {
        if (!this.stopped) {
            this.stopped = true;
            this.reason = reason;
        }
    }

    reset() {
        this.stopped = false;
        this.reason = null;
        this._lastEsc = null;
    }
}

module.exports = KillSwitch;
