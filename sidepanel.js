import { randomMusicIdeaVi, randomMusicPromptEn } from './core/random-music-idea.js';
import { MUSIC_GENRE_PRESETS } from './music-genre-presets.js';
import { mergeAudioDataUrlsToSingleWav } from './audio-merge.js';

const logEl = document.getElementById('log');
const metaEl = document.getElementById('meta');
const player = document.getElementById('player');
const sessionEl = document.getElementById('sessionStatus');

function log(line) {
    const t = new Date().toISOString().slice(11, 23);
    logEl.textContent += `[${t}] ${line}\n`;
    logEl.scrollTop = logEl.scrollHeight;
}

function logBlock(title, lines) {
    if (!lines || !lines.length) return;
    log(`—— ${title} ——`);
    lines.forEach((l) => log(typeof l === 'string' ? l : JSON.stringify(l)));
}

function send(type, payload = {}) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({ type, ...payload }, resolve);
    });
}

function setSession(ok, text) {
    sessionEl.textContent = text;
    sessionEl.classList.toggle('err', !ok);
}

async function refreshSession() {
    setSession(false, 'Đang kiểm tra session…');
    try {
        const r = await send('GET_GEMINI_TAB');
        if (r?.ok) {
            setSession(true, `Session OK — tab Gemini #${r.tabId} (${r.source || '?'})`);
            return true;
        }
        setSession(false, r?.error || 'Mở gemini.google.com rồi bấm Làm mới session.');
        return false;
    } catch (e) {
        setSession(false, `Lỗi: ${e.message}`);
        return false;
    }
}

function readDurationSec() {
    const n = parseInt(document.getElementById('durationTarget').value, 10);
    return Math.min(600, Math.max(120, Number.isFinite(n) ? n : 240));
}

function readGenreId() {
    const el = document.getElementById('genreSelect');
    return el?.value || 'auto';
}

/** Thời chờ StreamGenerate: track dài cần ≥5–6 phút chờ */
function computeStreamTimeoutMs(durationSec) {
    const s = durationSec != null ? durationSec : readDurationSec();
    return Math.min(600000, Math.max(300000, s * 1000 + 120000));
}

/**
 * Gán data URL cho <audio> — phải gọi load() sau khi đổi src, nếu không trình duyệt có thể
 * giữ buffer/metadata bài cũ → preview vẫn là nhạc / độ dài cũ dù đã tải file mới.
 */
function setAudioDataUrl(audioEl, dataUrl) {
    audioEl.pause();
    audioEl.removeAttribute('src');
    audioEl.load();
    audioEl.src = dataUrl;
    audioEl.load();
}

/** Đọc độ dài thực từ phần tử audio — đối chiếu mục tiêu >120s (server không bị ép). */
function attachDurationCheck(audioEl, targetSec) {
    const onMeta = () => {
        const d = audioEl.duration;
        if (!Number.isFinite(d) || d <= 0) {
            log('Không đọc được độ dài file (metadata).');
            return;
        }
        const s = Math.round(d);
        const min2 = 120;
        log(`Độ dài file thực (player): ~${s}s (≈ ${(d / 60).toFixed(2)} phút). Mục tiêu prompt: ~${targetSec}s.`);
        if (s < min2) {
            log(
                `Lưu ý: dưới ${min2}s — API Gemini Web đã reverse KHÔNG có tham số bắt buộc >2 phút; muốn dài hơn cần reverse thêm bước «Longer»/tương tự trên web hoặc chấp nhận giới hạn server.`,
            );
        }
    };
    audioEl.addEventListener('loadedmetadata', onMeta, { once: true });
}

(function fillGenreSelect() {
    const sel = document.getElementById('genreSelect');
    if (!sel) return;
    sel.innerHTML = MUSIC_GENRE_PRESETS.map(
        (g) => `<option value="${g.id}">${g.label}</option>`,
    ).join('');
})();

chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === 'DEBUG_LOG' && msg.message) {
        log(`${msg.logType || 'info'}: ${msg.message}`);
    }
});

document.getElementById('btnRefreshSession').addEventListener('click', () => {
    refreshSession().then((ok) => log(ok ? 'Session OK.' : 'Chưa có session — mở gemini.google.com.'));
});

document.getElementById('btnRandVi').addEventListener('click', () => {
    document.getElementById('idea').value = randomMusicIdeaVi();
    log('Đã điền ý tưởng VI ngẫu nhiên.');
});

document.getElementById('btnRandEn').addEventListener('click', () => {
    document.getElementById('promptOut').value = randomMusicPromptEn();
    log('Đã điền prompt EN ngẫu nhiên.');
});

document.getElementById('btnPrompt').addEventListener('click', async () => {
    const btn = document.getElementById('btnPrompt');
    const idea = document.getElementById('idea').value.trim() || randomMusicIdeaVi();
    document.getElementById('idea').value = idea;
    btn.disabled = true;
    metaEl.textContent = '';
    log('GENERATE_MUSIC_PROMPT (API)');
    try {
        const result = await send('GENERATE_MUSIC_PROMPT', {
            userIdea: idea,
            captions: [],
            genreId: readGenreId(),
            targetDurationSec: readDurationSec(),
        });
        if (result?.success) {
            document.getElementById('promptOut').value = result.musicPrompt || '';
            metaEl.textContent = `Preset: ${result.genreLabel || result.genre || '—'} | Mục tiêu ~${result.targetDurationSec || readDurationSec()}s\n\nModel genre: ${result.genre || '—'}\n\nLyrics / cấu trúc:\n${result.lyrics || '—'}`;
            log('Prompt OK — bước tiếp: bấm **Tạo nhạc (API)** hoặc **Prompt → Nhạc** (chỉ tạo prompt chưa tải file nhạc).');
            logBlock('promptDebugLogs', result.promptDebugLogs);
        } else {
            log(`Lỗi: ${result?.error || 'unknown'}`);
        }
    } catch (e) {
        log(`Exception: ${e.message}`);
    }
    btn.disabled = false;
});

/** Sau khi vừa StreamGenerate prompt JSON, cần cooldown trước Music Gen (tránh [13]).
 *  5s đủ để server reset rate limit giữa hai lần StreamGenerate liên tiếp. */
const PRE_STREAM_DELAY_AFTER_PROMPT_MS = 5000;

async function runGenerateAudio(opts = {}) {
    const prompt = document.getElementById('promptOut').value.trim();
    if (!prompt) {
        log('Nhập prompt hoặc bấm prompt ngẫu nhiên.');
        return;
    }
    const busy = ['btnAudio', 'btnOneShot', 'btnPromptThenAudio'];
    busy.forEach((id) => { document.getElementById(id).disabled = true; });
    player.pause();
    player.removeAttribute('src');
    player.load();
    log(`GENERATE_MUSIC_AUDIO (API) — bắt đầu — prompt: ${prompt.slice(0, 80)}…`);
    try {
        const result = await send('GENERATE_MUSIC_AUDIO', {
            prompt,
            genreId: readGenreId(),
            streamTimeoutMs: computeStreamTimeoutMs(),
            maxPollMs: 240000,
            preStreamDelayMs: opts.preStreamDelayMs ?? 0,
            longerPasses: 4,
            longerPassDelayMs: 14000,
            te6PollMs: 180000,
        });
        logBlock('audioDebugLogs', result?.audioDebugLogs);
        if (result?.success && Array.isArray(result.base64Parts) && result.base64Parts.length > 0) {
            try {
                if (result.base64Parts.length === 1) {
                    setAudioDataUrl(player, result.base64Parts[0]);
                    log(`Audio OK — 1 chunk (via=${result.via || '?'})`);
                } else {
                    log(`Ghép ${result.base64Parts.length} chunk MP3 → WAV (Web Audio)…`);
                    const merged = await mergeAudioDataUrlsToSingleWav(result.base64Parts);
                    setAudioDataUrl(player, merged);
                    log(`Audio OK — đã ghép chunk (via=${result.via || '?'})`);
                }
                attachDurationCheck(player, readDurationSec());
            } catch (e) {
                log(`Lỗi ghép chunk: ${e.message}`);
            }
        } else if (result?.success && result.base64) {
            setAudioDataUrl(player, result.base64);
            log(`Audio OK (via=${result.via || '?'})`);
            attachDurationCheck(player, readDurationSec());
        } else {
            log(`Lỗi audio: ${result?.error || 'unknown'} (via=${result.via || '?'})`);
        }
    } catch (e) {
        log(`Exception: ${e.message}`);
    } finally {
        busy.forEach((id) => { document.getElementById(id).disabled = false; });
    }
}

document.getElementById('btnAudio').addEventListener('click', runGenerateAudio);

document.getElementById('btnPromptThenAudio').addEventListener('click', async () => {
    const idea = document.getElementById('idea').value.trim() || randomMusicIdeaVi();
    document.getElementById('idea').value = idea;
    const btnPrompt = document.getElementById('btnPrompt');
    const busy = ['btnPrompt', 'btnPromptThenAudio', 'btnAudio', 'btnOneShot'];
    busy.forEach((id) => { document.getElementById(id).disabled = true; });
    metaEl.textContent = '';
    log('Chuỗi Prompt → Nhạc: đang tạo prompt…');
    try {
        const result = await send('GENERATE_MUSIC_PROMPT', {
            userIdea: idea,
            captions: [],
            genreId: readGenreId(),
            targetDurationSec: readDurationSec(),
        });
        if (!result?.success) {
            log(`Tạo prompt lỗi: ${result?.error || 'unknown'}`);
            return;
        }
        document.getElementById('promptOut').value = result.musicPrompt || '';
        metaEl.textContent = `Preset: ${result.genreLabel || result.genre || '—'} | Mục tiêu ~${result.targetDurationSec || readDurationSec()}s\n\nModel genre: ${result.genre || '—'}\n\nLyrics / cấu trúc:\n${result.lyrics || '—'}`;
        log(`Prompt xong → chờ ~${PRE_STREAM_DELAY_AFTER_PROMPT_MS / 1000}s rồi tạo nhạc (tránh rate limit [13])…`);
        await runGenerateAudio({ preStreamDelayMs: PRE_STREAM_DELAY_AFTER_PROMPT_MS });
    } catch (e) {
        log(`Exception: ${e.message}`);
    } finally {
        busy.forEach((id) => { document.getElementById(id).disabled = false; });
    }
});

document.getElementById('btnOneShot').addEventListener('click', async () => {
    document.getElementById('promptOut').value = randomMusicPromptEn();
    log('Một lần: prompt ngẫu nhiên → tạo nhạc (API).');
    await runGenerateAudio();
});

send('PING').then((r) => {
    if (r?.ok) log(`PING ok v${r.version} | ${r.mode || 'api'}`);
});

refreshSession().then((ok) => {
    if (ok) log('Side panel: session sẵn sàng.');
});
