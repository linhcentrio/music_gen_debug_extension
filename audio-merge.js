/**
 * Ghép nhiều data URL (mp3/mp4/wav sau decode) thành một WAV PCM — dùng trong side panel (có AudioContext).
 */

function writeString(view, offset, s) {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
}

function encodeWavFromAudioBuffer(buf) {
    const channels = buf.numberOfChannels;
    const sampleRate = buf.sampleRate;
    const samples = buf.length;
    const interleaved = new Float32Array(samples * channels);
    for (let i = 0; i < samples; i++) {
        for (let c = 0; c < channels; c++) {
            interleaved[i * channels + c] = buf.getChannelData(c)[i];
        }
    }
    const pcm = new Int16Array(interleaved.length);
    for (let i = 0; i < interleaved.length; i++) {
        const s = Math.max(-1, Math.min(1, interleaved[i]));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    const header = 44;
    const out = new ArrayBuffer(header + pcm.byteLength);
    const view = new DataView(out);
    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + pcm.byteLength, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    writeString(view, 36, 'data');
    view.setUint32(40, pcm.byteLength, true);
    new Uint8Array(out, 44).set(new Uint8Array(pcm.buffer));
    return out;
}

function ab2b64(buffer) {
    const bytes = new Uint8Array(buffer);
    const chunk = 0x8000;
    let bin = '';
    for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
}

/** Resample buffer về sampleRate đích (OfflineAudioContext). */
async function resampleBuffer(audioBuffer, targetRate) {
    const offline = new OfflineAudioContext(
        audioBuffer.numberOfChannels,
        Math.ceil(audioBuffer.duration * targetRate),
        targetRate,
    );
    const src = offline.createBufferSource();
    src.buffer = audioBuffer;
    src.connect(offline.destination);
    src.start(0);
    return offline.startRendering();
}

/** Nối tuần tự các buffer (cùng số kênh; đã cùng sample rate). */
function concatAudioBuffers(buffers) {
    if (!buffers.length) return null;
    const channels = buffers[0].numberOfChannels;
    const rate = buffers[0].sampleRate;
    let len = 0;
    for (const b of buffers) {
        if (b.numberOfChannels !== channels) {
            throw new Error(`Số kênh lệch: ${b.numberOfChannels} vs ${channels}`);
        }
        if (b.sampleRate !== rate) {
            throw new Error(`Sample rate lệch: ${b.sampleRate} vs ${rate}`);
        }
        len += b.length;
    }
    const out = new AudioBuffer({ numberOfChannels: channels, length: len, sampleRate: rate });
    let offset = 0;
    for (const b of buffers) {
        for (let c = 0; c < channels; c++) {
            out.getChannelData(c).set(b.getChannelData(c), offset);
        }
        offset += b.length;
    }
    return out;
}

/**
 * @param {string[]} dataUrls — data:audio/...;base64,...
 * @returns {Promise<string>} data:audio/wav;base64,...
 */
export async function mergeAudioDataUrlsToSingleWav(dataUrls) {
    if (!dataUrls?.length) throw new Error('Thiếu data URL');
    if (dataUrls.length === 1) return dataUrls[0];

    const ctx = new AudioContext();
    const decoded = [];
    try {
        for (let i = 0; i < dataUrls.length; i++) {
            const resp = await fetch(dataUrls[i]);
            const buf = await resp.arrayBuffer();
            decoded.push(await ctx.decodeAudioData(buf));
        }
    } finally {
        await ctx.close().catch(() => {});
    }

    const targetRate = decoded[0].sampleRate;
    const normalized = [];
    for (const b of decoded) {
        if (b.sampleRate === targetRate) {
            normalized.push(b);
        } else {
            normalized.push(await resampleBuffer(b, targetRate));
        }
    }

    const merged = concatAudioBuffers(normalized);
    const wav = encodeWavFromAudioBuffer(merged);
    return `data:audio/wav;base64,${ab2b64(wav)}`;
}
