/**
 * Music Gen Debug — Service Worker: 100% API (StreamGenerate + poll).
 * Không inject / không gõ text / không thao tác DOM tab Gemini.
 * Tab Gemini chỉ cần mở để lấy session (AT, BL, SID, cookie).
 */
import { generateMusicPrompt } from './music-prompt.js';
import { generateMusicViaAPI } from './music-audio-stream.js';

function dbg(message, logType = 'info') {
    console.log('[MusicDbg]', message);
    chrome.runtime.sendMessage({ type: 'DEBUG_LOG', message, logType }).catch(() => {});
}

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

let audioGenInFlight = false;

async function findGeminiTab() {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (active?.url?.includes('gemini.google.com')) {
        return { ok: true, tabId: active.id, url: active.url, source: 'active' };
    }
    const all = await chrome.tabs.query({});
    const g = all.find((t) => t.url && t.url.includes('gemini.google.com'));
    if (g?.id != null) {
        return { ok: true, tabId: g.id, url: g.url, source: 'scan' };
    }
    return { ok: false, tabId: null, url: null, error: 'Mở gemini.google.com trước (cần session)' };
}

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
    if (request.type === 'PING') {
        sendResponse({
            ok: true,
            version: chrome.runtime.getManifest().version,
            target: 'https://gemini.google.com/app?hl=vi',
            ui: 'side_panel',
            mode: 'api-only',
        });
        return;
    }

    if (request.type === 'GET_GEMINI_TAB') {
        findGeminiTab().then(sendResponse).catch((e) => sendResponse({ ok: false, error: e.message }));
        return true;
    }

    if (request.type === 'GENERATE_MUSIC_PROMPT') {
        (async () => {
            try {
                dbg('=== GENERATE_MUSIC_PROMPT ===');
                const result = await generateMusicPrompt({
                    userIdea: request.userIdea || '',
                    captions: request.captions || [],
                    knowledgeContext: request.knowledgeContext || '',
                    genreId: request.genreId || 'auto',
                    targetDurationSec: request.targetDurationSec,
                    onProgress: (stage, msg) => dbg(`[${stage}] ${msg}`),
                });
                const logs = result.debugLogs || [];
                dbg(`=== GENERATE_MUSIC_PROMPT xong ===`);
                const { debugLogs: _d, ...rest } = result;
                sendResponse({ success: true, ...rest, promptDebugLogs: logs });
            } catch (error) {
                dbg(`GENERATE_MUSIC_PROMPT lỗi: ${error.message}`, 'error');
                sendResponse({ success: false, error: error.message });
            }
        })();
        return true;
    }

    if (request.type === 'GENERATE_MUSIC_AUDIO') {
        if (audioGenInFlight) {
            dbg('GENERATE_MUSIC_AUDIO bỏ qua — đang chạy', 'warning');
            sendResponse({ success: false, error: 'Đang tạo nhạc — chờ xong.', audioDebugLogs: [] });
            return true;
        }
        audioGenInFlight = true;
        (async () => {
            const logs = [];
            const pushLog = (line) => { logs.push(line); dbg(line); };
            try {
                pushLog('=== GENERATE_MUSIC_AUDIO (API-only) ===');
                const prompt = request.prompt || '';
                if (!prompt) {
                    sendResponse({ success: false, error: 'Chưa có prompt', audioDebugLogs: logs });
                    return;
                }
                pushLog(`Prompt: ${prompt.slice(0, 120)}…`);

                const result = await generateMusicViaAPI(prompt, (m) => pushLog(m), {
                    streamTimeoutMs: request.streamTimeoutMs,
                    maxPollMs: request.maxPollMs,
                    genreId: request.genreId || 'auto',
                    preStreamDelayMs: request.preStreamDelayMs,
                    longerPasses: request.longerPasses,
                    longerPassDelayMs: request.longerPassDelayMs,
                    te6PollMs: request.te6PollMs,
                });

                pushLog(`=== Kết thúc: success=${result.success} via=${result.via || '—'} ===`);
                sendResponse({
                    success: result.success,
                    base64: result.base64 || null,
                    base64Parts: result.base64Parts || null,
                    error: result.error || null,
                    audioDebugLogs: logs,
                    via: result.via || null,
                });
            } catch (e) {
                pushLog(`Exception: ${e.message}`);
                sendResponse({ success: false, error: e.message, audioDebugLogs: logs });
            } finally {
                audioGenInFlight = false;
            }
        })();
        return true;
    }

    return false;
});
