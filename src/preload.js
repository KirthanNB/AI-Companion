// src/preload.js - Safe contextBridge API for renderer & setup wizard
const { contextBridge, ipcRenderer } = require('electron');

const SEND_CHANNELS = new Set([
    'log-to-console',
    'audio-input-chunk',
    'vision-mode-changed',
    'set-ignore-mouse-events',
    'setup-complete',
    'force-top'
]);

const INVOKE_CHANNELS = new Set([
    'toggle-voice-mode',
    'quit-app',
    'open-settings',
    'get-saved-credentials',
    'save-setup-info',
    'reset-credentials',
    'open-external-url'
]);

const RECEIVE_CHANNELS = new Set([
    'voice-mode-changed',
    'voice-status',
    'voice-error',
    'voice-interrupted',
    'play-audio-chunk',
    'reset-ui-controls',
    'screen-share-changed'
]);

contextBridge.exposeInMainWorld('companionAPI', {
    send(channel, ...args) {
        if (!SEND_CHANNELS.has(channel)) return;
        ipcRenderer.send(channel, ...args);
    },
    invoke(channel, ...args) {
        if (!INVOKE_CHANNELS.has(channel)) {
            return Promise.reject(new Error(`Blocked IPC channel: ${channel}`));
        }
        return ipcRenderer.invoke(channel, ...args);
    },
    on(channel, listener) {
        if (!RECEIVE_CHANNELS.has(channel) || typeof listener !== 'function') return () => {};
        const wrapped = (_event, ...args) => listener(...args);
        ipcRenderer.on(channel, wrapped);
        return () => ipcRenderer.removeListener(channel, wrapped);
    }
});
