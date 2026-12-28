// src/audio-worklet.js - Off-main-thread 16kHz PCM mic capture
class PcmCaptureProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this._bufferSize = 1024; // ~64ms at 16kHz
        this._buffer = new Int16Array(this._bufferSize);
        this._offset = 0;
    }

    process(inputs) {
        const input = inputs[0];
        if (!input || !input[0]) return true;
        const channel = input[0];

        for (let i = 0; i < channel.length; i++) {
            const s = Math.max(-1, Math.min(1, channel[i]));
            this._buffer[this._offset++] = s < 0 ? s * 0x8000 : s * 0x7FFF;

            if (this._offset >= this._bufferSize) {
                const chunk = this._buffer.slice(0);
                this.port.postMessage(chunk.buffer, [chunk.buffer]);
                this._offset = 0;
            }
        }
        return true;
    }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
