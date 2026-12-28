// src/core/AutomationRunner.js
// Decoupled background task queue so slow tools never block Gemini Live Voice.

const EventEmitter = require('events');

class AutomationRunner extends EventEmitter {
    constructor({ maxHistory = 20 } = {}) {
        super();
        this.maxHistory = maxHistory;
        this.tasks = new Map();
        this.nextId = 1;
    }

    /**
     * Enqueue a task to execute asynchronously without blocking the caller.
     * @param {Object} opts
     * @param {string} opts.name - Tool name (e.g. 'run_shell', 'create_project')
     * @param {string} opts.label - Human-readable summary
     * @param {() => Promise<any>} opts.run - Async work function
     * @returns {Object} Initial task metadata
     */
    enqueue({ name, label, run }) {
        const id = `task-${this.nextId++}`;
        const task = {
            id,
            name,
            label: label || name,
            status: 'queued',
            createdAt: Date.now(),
            startedAt: null,
            finishedAt: null,
            result: null,
            error: null
        };

        this.tasks.set(id, task);
        this._pruneHistory();

        setImmediate(async () => {
            task.status = 'running';
            task.startedAt = Date.now();
            this.emit('task-started', this._snapshot(task));

            try {
                const output = await run();
                task.status = 'completed';
                task.finishedAt = Date.now();
                task.result = typeof output === 'string'
                    ? output
                    : JSON.stringify(output);
                this.emit('task-completed', this._snapshot(task));
            } catch (err) {
                task.status = 'failed';
                task.finishedAt = Date.now();
                task.error = err?.message || String(err);
                this.emit('task-failed', this._snapshot(task));
            }
        });

        return this._snapshot(task);
    }

    listTasks() {
        return Array.from(this.tasks.values())
            .sort((a, b) => b.createdAt - a.createdAt)
            .map((t) => this._snapshot(t));
    }

    getTask(id) {
        const task = this.tasks.get(id);
        return task ? this._snapshot(task) : null;
    }

    _snapshot(task) {
        return {
            id: task.id,
            name: task.name,
            label: task.label,
            status: task.status,
            createdAt: task.createdAt,
            startedAt: task.startedAt,
            finishedAt: task.finishedAt,
            result: task.result,
            error: task.error
        };
    }

    _pruneHistory() {
        if (this.tasks.size <= this.maxHistory) return;
        const completed = Array.from(this.tasks.values())
            .filter((t) => t.status === 'completed' || t.status === 'failed')
            .sort((a, b) => a.createdAt - b.createdAt);

        while (this.tasks.size > this.maxHistory && completed.length > 0) {
            const oldest = completed.shift();
            this.tasks.delete(oldest.id);
        }
    }
}

module.exports = AutomationRunner;
