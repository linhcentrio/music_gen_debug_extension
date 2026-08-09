/**
 * ImageForge — Gemini Engine (Compact)
 * ======================================
 * Minimal engine for Gemini Web chat via StreamGenerate.
 * Stripped from gemini-web-agent's full 1400-line version:
 *   ✅ Kept: sendPrompt, streaming, session management, response parsing
 *   ❌ Removed: runToolUseLoop, PROMPT_BLOCKS, force agent, browser automation,
 *              tool-definitions, self-correction, action extraction, intent classification
 *
 * Usage: import { geminiEngine } from './gemini-engine.js';
 *        await geminiEngine.init();
 *        const { text } = await geminiEngine.sendPrompt('Hello');
 */

import { sessionManager } from './session-manager.js';
import { DEFAULT_MODEL, getModelByName } from './models.js';
import { getMusicGenTemplateForGenre } from '../music-gen-template-presets.js';

const GEMINI_BASE = 'https://gemini.google.com';
const CHAT_ENDPOINT = '/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate';

/**
 * Giải mã chuỗi \\uXXXX trong raw body (giống JSON).
 * Lưu ý: trong JS, /\\u003d/g KHÔNG khớp "\\u003d" — \\u003d trong regex = "\\" + ký tự Unicode "=".
 */
export function decodeJsonUnicodeEscapes(raw) {
    if (!raw || typeof raw !== 'string') return raw;
    return raw.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) =>
        String.fromCharCode(parseInt(hex, 16)),
    );
}

const RE_USERCONTENT = /https:\/\/contribution\.usercontent\.google\.com\/download[^\s"'),]+/g;

export function isValidUsercontentDownloadUrl(u) {
    if (!u || typeof u !== 'string') return false;
    try {
        const clean = u.replace(/\\(.)/g, '$1').trim();
        const url = new URL(clean);
        if (!url.hostname.endsWith('contribution.usercontent.google.com')) return false;
        if (!url.pathname.endsWith('/download')) return false;
        const c = url.searchParams.get('c');
        if (!c || c.length < 16) return false;
        return true;
    } catch {
        return false;
    }
}

function cleanUrl(raw) {
    let s = raw.replace(/\\(.)/g, '$1').trim();
    /* JSON đôi khi thừa \ cuối chuỗi URL → gây HTTP 400 khi fetch */
    s = s.replace(/\\+$/, '').trim();
    return s;
}

/**
 * Duyệt cây JSON đã parse. Khi gặp chuỗi:
 *  - Nếu trông giống JSON lồng → JSON.parse lần nữa rồi đệ quy (giải mã \\u003d → =)
 *  - Nếu không → regex trích URL, strip backslash escape còn sót
 */
function extractUrlsFromParsedJsonRecursive(value, out, depth) {
    if (value == null || (depth || 0) > 6) return;
    if (typeof value === 'string') {
        if (value.length > 2 && (value[0] === '[' || value[0] === '{')) {
            try {
                const parsed = JSON.parse(value);
                extractUrlsFromParsedJsonRecursive(parsed, out, (depth || 0) + 1);
                return;
            } catch (_) { /* not nested JSON — continue with regex */ }
        }
        if (!value.includes('contribution.usercontent.google.com/download')) return;
        let m;
        const re = new RegExp(RE_USERCONTENT.source, 'g');
        while ((m = re.exec(value)) !== null) {
            const candidate = cleanUrl(decodeJsonUnicodeEscapes(m[0]));
            if (isValidUsercontentDownloadUrl(candidate)) out.push(candidate);
        }
        return;
    }
    if (Array.isArray(value)) {
        for (const x of value) extractUrlsFromParsedJsonRecursive(x, out, depth);
        return;
    }
    if (typeof value === 'object') {
        for (const k of Object.keys(value)) extractUrlsFromParsedJsonRecursive(value[k], out, depth);
    }
}

/**
 * Trích URL từ mọi dòng JSON trong raw body StreamGenerate / batchexecute.
 * JSON.parse lần 1 (dòng) → đệ quy string → JSON.parse lần 2 (chuỗi lồng) → \\u003d thành =.
 */
function extractUsercontentUrlsFromJsonLines(rawText) {
    const out = [];
    const text = rawText.replace(")]}'\n", '').replace(")]}'", '').trim();
    for (const line of text.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('[')) continue;
        try {
            const data = JSON.parse(trimmed);
            extractUrlsFromParsedJsonRecursive(data, out, 0);
        } catch (_) { /* skip */ }
    }
    return out;
}

/**
 * Trích id thẻ nhạc (rc_…) từ body StreamGenerate — cần cho batchexecute Te6DCf (action 1004 Longer).
 * Ưu tiên rc_ **gần** link contribution (trước offset URL đầu tiên); nếu không có thì lấy rc_ cuối stream.
 */
export function extractLastRcIdFromStream(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    const all = [...rawText.matchAll(/\brc_[a-f0-9]{8,}\b/gi)].map((m) => m[0]);
    if (!all.length) return null;
    const idxContrib = rawText.indexOf('contribution.usercontent.google.com');
    if (idxContrib > 0) {
        const before = rawText.slice(0, idxContrib);
        const near = [...before.matchAll(/\brc_[a-f0-9]{8,}\b/gi)].map((m) => m[0]);
        if (near.length) return near[near.length - 1];
    }
    return all[all.length - 1];
}

export function extractUsercontentDownloadUrls(rawText) {
    if (!rawText || typeof rawText !== 'string') return [];

    const decoded = decodeJsonUnicodeEscapes(rawText);
    const rawMatches = decoded.match(RE_USERCONTENT) || [];
    const fromRegex = rawMatches
        .map((s) => cleanUrl(decodeJsonUnicodeEscapes(s)))
        .filter(isValidUsercontentDownloadUrl);

    const fromJson = extractUsercontentUrlsFromJsonLines(rawText);

    return [...new Set([...fromRegex, ...fromJson])];
}

let _requestId = 100000;

// Restore _requestId from storage to avoid duplicates after SW restart
(async () => {
    try {
        const stored = await chrome.storage.local.get('musicdbg_request_id');
        if (stored.musicdbg_request_id && stored.musicdbg_request_id > _requestId) {
            _requestId = stored.musicdbg_request_id;
        }
    } catch (_) { /* first run */ }
})();

function getNextRequestId() {
    _requestId += 1;
    if (_requestId % 10 === 0) {
        chrome.storage.local.set({ musicdbg_request_id: _requestId }).catch(() => {});
    }
    return _requestId;
}

function generateUUID() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return crypto.randomUUID().toUpperCase();
    }
    const hex = () => Math.random().toString(16).substring(2, 10).toUpperCase();
    return `${hex()}-${hex().slice(0, 4)}-${hex().slice(0, 4)}-${hex().slice(0, 4)}-${hex()}${hex().slice(0, 4)}`;
}

/** 16 ký tự hex — giống client page id trong capture StreamGenerate nhạc */
function randomHex16() {
    const a = new Uint8Array(8);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        crypto.getRandomValues(a);
    } else {
        for (let i = 0; i < 8; i++) a[i] = Math.floor(Math.random() * 256);
    }
    return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let _musicGenInnerTemplate = null;

/** Mảng 69 phần tử từ music-gen-payload.txt (preset boom_bap / 7SAXCf…) */
async function loadMusicGenInnerTemplate() {
    if (_musicGenInnerTemplate) return _musicGenInnerTemplate;
    if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
        const url = chrome.runtime.getURL('core/music-gen-inner-template.json');
        const r = await fetch(url);
        if (!r.ok) throw new Error(`Không tải music-gen-inner-template.json: ${r.status}`);
        _musicGenInnerTemplate = await r.json();
        return _musicGenInnerTemplate;
    }
    throw new Error('Music Gen template chỉ dùng được trong extension (chrome.runtime)');
}

// ============================================================================
// CHAT SESSION
// ============================================================================

export class ChatSession {
    constructor(options = {}) {
        this.conversationId = options.conversationId || null;
        this.responseId = options.responseId || null;
        this.model = options.model || DEFAULT_MODEL;
    }

    reset() {
        this.conversationId = null;
        this.responseId = null;
    }
}

// ============================================================================
// GEMINI ENGINE
// ============================================================================

export class GeminiEngine {
    constructor() {
        this.currentSession = null;
        this.currentModel = DEFAULT_MODEL;
        this._initialized = false;
    }

    async init() {
        if (this._initialized) return;
        await sessionManager.getSession();
        this._initialized = true;
        console.log('[GeminiEngine] ✅ Initialized');
    }

    setModel(modelName) {
        const model = getModelByName(modelName);
        if (!model) throw new Error(`Unknown model: ${modelName}`);
        this.currentModel = model;
    }

    startChat(options = {}) {
        this.currentSession = new ChatSession({ model: this.currentModel, ...options });
        return this.currentSession;
    }

    /**
     * Send prompt to Gemini Web and get full response.
     * Retries up to 3 times with exponential backoff.
     */
    async sendPrompt(prompt, options = {}) {
        const maxRetries = options.retries ?? 3;
        let lastError;

        for (let attempt = 0; attempt <= maxRetries; attempt++) {
            try {
                if (attempt > 0) {
                    console.log(`[GeminiEngine] Retry ${attempt}/${maxRetries}`);
                }
                return await this._doSendPrompt(prompt, options);
            } catch (error) {
                lastError = error;
                console.warn(`[GeminiEngine] Attempt ${attempt + 1} failed:`, error.message);

                if (error.status === 429) {
                    const mult = options.musicGen ? 12000 : 5000;
                    const cap = options.musicGen ? 90000 : 30000;
                    const waitMs = Math.min((attempt + 2) * mult, cap);
                    console.log(`[GeminiEngine] Rate limit — chờ ${waitMs / 1000}s trước lần thử tiếp…`);
                    await new Promise((r) => setTimeout(r, waitMs));
                } else if (error.status === 401 || error.status === 403 || error.status === 400) {
                    sessionManager.invalidate();
                    if (this.currentSession) this.currentSession.reset();
                    await sessionManager.extractSession();
                    const delay = Math.min((attempt + 1) * 2000, 10000);
                    await new Promise(r => setTimeout(r, delay));
                } else {
                    const delay = Math.min((attempt + 1) * 2000, 10000);
                    await new Promise(r => setTimeout(r, delay));
                }
            }
        }
        throw lastError;
    }

    // ─── Private ─────────────────────────────────────────────────────────

    async _doSendPrompt(prompt, options = {}) {
        await this.init();

        const session = await sessionManager.getSession();
        const chatSession = this.currentSession || this.startChat();

        const url = this._buildUrl(session);
        let payload;
        if (options.musicGen) {
            const template = await loadMusicGenInnerTemplate();
            const requestUuid = generateUUID();
            options._musicGenRequestUuid = requestUuid;
            options._musicGenClientPageId = randomHex16();
            payload = this._buildMusicGenPayload(
                prompt, chatSession, template, requestUuid, true, options.musicGenreId,
            );
        } else {
            payload = this._buildPayload(prompt, chatSession);
        }
        let headers = await this._buildHeaders(session, options);

        console.log(`[GeminiEngine] 📤 ${prompt.slice(0, 80)}...`);

        const controller = new AbortController();
        const timeoutMs = options.timeoutMs ?? 60000;
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        if (options.abortSignal) {
            if (options.abortSignal.aborted) controller.abort();
            else options.abortSignal.addEventListener('abort', () => controller.abort(), { once: true });
        }

        try {
            let response = await fetch(url, {
                method: 'POST', headers, body: payload,
                credentials: 'include', signal: controller.signal,
            });

            if (response.status === 400 && options.musicGen) {
                console.warn('[GeminiEngine] Music Gen 400 — thử lại giữ requestToken/hash từ template capture…');
                const template2 = await loadMusicGenInnerTemplate();
                const requestUuid2 = generateUUID();
                options._musicGenRequestUuid = requestUuid2;
                options._musicGenClientPageId = randomHex16();
                payload = this._buildMusicGenPayload(
                    prompt, chatSession, template2, requestUuid2, false, options.musicGenreId,
                );
                headers = await this._buildHeaders(session, options);
                response = await fetch(url, {
                    method: 'POST', headers, body: payload,
                    credentials: 'include', signal: controller.signal,
                });
            }

            clearTimeout(timeoutId);

            // Session expired → auto-retry once
            if (response.status === 401 || response.status === 403) {
                sessionManager.invalidate();
                await sessionManager.extractSession();
                const newSession = await sessionManager.getSession();
                const retryResp = await fetch(this._buildUrl(newSession), {
                    method: 'POST',
                    headers: await this._buildHeaders(newSession, options),
                    body: payload, credentials: 'include', signal: controller.signal,
                });
                if (retryResp.ok) {
                    const rawRetry = await retryResp.text();
                    const { text, conversationId, responseId } = this._parseResponse(rawRetry);
                    const mediaUrls = extractUsercontentDownloadUrls(rawRetry);
                    const musicCardRcId = extractLastRcIdFromStream(rawRetry);
                    if (text && options.onChunk) options.onChunk(text);
                    if (conversationId) chatSession.conversationId = conversationId;
                    if (responseId) chatSession.responseId = responseId;
                    return { text: text || '', mediaUrls, musicCardRcId };
                }
                const err = new Error(`Gemini API error: ${response.status}`);
                err.status = response.status;
                throw err;
            }

            if (response.status === 400) {
                sessionManager.invalidate();
                const err = new Error('Gemini API error: 400');
                err.status = 400;
                throw err;
            }

            if (!response.ok) throw new Error(`HTTP ${response.status}`);

            const rawText = await response.text();

            if (rawText.includes('contribution.usercontent.google.com')) {
                const idx = rawText.indexOf('contribution.usercontent.google.com');
                console.log('[GeminiEngine] 🔗 Raw body chứa contribution URL tại offset', idx,
                    '— snippet:', rawText.slice(Math.max(0, idx - 30), idx + 200));
            }

            const mediaUrls = extractUsercontentDownloadUrls(rawText);
            const musicCardRcId = extractLastRcIdFromStream(rawText);
            const { text, conversationId, responseId } = this._parseResponse(rawText);

            // Detect rate limit / conversation rejection (error [13])
            // Không coi là lỗi nếu body đã có URL tải nhạc (music-gen-payload)
            if (!text && mediaUrls.length === 0 && rawText.length < 2000 && rawText.includes('[13]')) {
                if (chatSession) chatSession.reset();
                this.currentSession = null;
                const err = new Error('Gemini rate limit (error [13])');
                err.status = 429;
                throw err;
            }

            if (text && options.onChunk) options.onChunk(text);
            if (conversationId) chatSession.conversationId = conversationId;
            if (responseId) chatSession.responseId = responseId;

            return { text: text || '', mediaUrls, musicCardRcId };
        } catch (fetchError) {
            clearTimeout(timeoutId);
            throw fetchError;
        }
    }

    _buildUrl(session) {
        const params = new URLSearchParams({
            bl: session.blValue,
            'f.sid': session.sessionId || '',
            hl: 'vi',
            _reqid: String(getNextRequestId()),
            rt: 'c',
        });
        return `${GEMINI_BASE}${session.accountPrefix || ''}${CHAT_ENDPOINT}?${params}`;
    }

    async _buildHeaders(session, options = {}) {
        const sapisidHash = await sessionManager.buildSapisidHash();
        const cookieHeader = sessionManager.buildCookieHeader();

        const requestUuid = options._musicGenRequestUuid || generateUUID();
        const clientPageId = options._musicGenClientPageId || randomHex16();

        const headers = {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-Same-Domain': '1',
            'Origin': 'https://gemini.google.com',
            'Referer': 'https://gemini.google.com/',
            'x-goog-ext-525001261-jspb': options.musicGen
                ? `[1,null,null,null,"${clientPageId}",null,null,0,[4],null,null,3]`
                : '[1,null,null,null,null,null,null,null,[4],null,null,3]',
            'x-goog-ext-525005358-jspb': options.musicGen
                ? `["${requestUuid}",1]`
                : `["${generateUUID()}",1]`,
            'x-goog-ext-73010989-jspb': '[0]',
            'x-goog-ext-73010990-jspb': '[0]',
        };

        if (sapisidHash) headers['Authorization'] = `SAPISIDHASH ${sapisidHash}`;
        if (cookieHeader) headers['Cookie'] = cookieHeader;
        if (this.currentModel.headers) Object.assign(headers, this.currentModel.headers);

        return headers;
    }

    /**
     * Build payload khớp capture music-gen-payload.txt.
     * So sánh vị trí [3]=requestToken, [4]=contentHash, [17]=[[0]], [49]=21
     * Nếu thiếu requestToken/contentHash thì để null — server vẫn xử lý.
     */
    _buildPayload(prompt, chatSession) {
        const requestUuid = generateUUID();

        const context = chatSession?.conversationId && chatSession?.responseId
            ? [chatSession.conversationId, chatSession.responseId, '', null, null, null, null, null, null, '']
            : ['', '', '', null, null, null, null, null, null, ''];

        const innerPayload = JSON.stringify([
            [prompt, 0, null, null, null, null, 0],     // [0]  prompt
            ['vi'],                                      // [1]  language
            context,                                     // [2]  conversation context
            null,                                        // [3]  requestToken (page-generated — null OK)
            null,                                        // [4]  contentHash (page-generated — null OK)
            null,                                        // [5]
            [1],                                         // [6]
            1,                                           // [7]
            null, null,                                  // [8-9]
            1,                                           // [10]
            0,                                           // [11]
            null, null, null, null, null,                // [12-16]
            [[0]],                                       // [17]  ← capture có [[0]]
            0,                                           // [18]
            null, null, null, null, null, null, null, null, // [19-26]
            1,                                           // [27]
            null, null,                                  // [28-29]
            [4],                                         // [30]
            null, null, null, null, null, null, null, null, null, null, // [31-40]
            [1],                                         // [41]
            null, null, null, null, null, null, null,    // [42-48]
            21,                                          // [49]  ← capture có 21
            null, null, null,                            // [50-52]
            0,                                           // [53]
            null, null, null, null, null,                // [54-58]
            requestUuid,                                 // [59]  UUID
            null,                                        // [60]
            [],                                          // [61]
            null, null, null, null, null, null,          // [62-67]
            2,                                           // [68]
        ]);

        const outerPayload = JSON.stringify([null, innerPayload]);
        const session = sessionManager.session;
        return `f.req=${encodeURIComponent(outerPayload)}&at=${encodeURIComponent(session?.atValue || '')}&`;
    }

    /**
     * Payload StreamGenerate — khớp new_payload.txt + music-gen-payload:
     * - inner[0][0] = mô tả người dùng (cùng chỗ web gửi khi có chip nhạc + ô mô tả).
     * - inner[0][9][6][3], [4][0..2] = templateId + tiêu đề thẻ + ảnh/mp3 mẫu gstatic (theo thể loại).
     * inner[59] = UUID (khớp header 525005358). Token [3]/[4] có thể null khi clearSessionTokens.
     * ⚠️ inner[2] PHẢI là context rỗng ["","","",…] — nếu chèn convId/respId vào,
     *    server chỉ gen preview 30s thay vì full-length track.
     */
    _buildMusicGenPayload(prompt, chatSession, template, requestUuid, clearSessionTokens = true, musicGenreId) {
        const inner = JSON.parse(JSON.stringify(template));
        const safe = String(prompt || 'Instrumental').replace(/\s+/g, ' ').trim().slice(0, 500);
        const t = getMusicGenTemplateForGenre(musicGenreId || 'auto');
        try {
            inner[0][0] = safe;
            inner[0][9][6][3] = t.templateId;
            inner[0][9][6][4][0] = t.templateId;
            inner[0][9][6][4][1] = t.cardTitle;
            inner[0][9][6][4][2][0][0] = t.imageUrl;
            inner[0][9][6][4][2][1][0] = t.previewMp3Url;
        } catch (e) {
            console.warn('[GeminiEngine] Cấu trúc template music lệch:', e.message);
            throw new Error('Music Gen: template inner không hợp lệ');
        }
        inner[59] = requestUuid;
        if (clearSessionTokens) {
            inner[3] = null;
            inner[4] = null;
        }

        const innerStr = JSON.stringify(inner);
        const outerPayload = JSON.stringify([null, innerStr]);
        const session = sessionManager.session;
        return `f.req=${encodeURIComponent(outerPayload)}&at=${encodeURIComponent(session?.atValue || '')}&`;
    }

    _parseResponse(rawText) {
        const text = rawText.replace(")]}'\n", '').replace(")]}'", '').trim();
        const lines = text.split('\n');
        let fullText = '';
        let conversationId = null;
        let responseId = null;

        for (const line of lines) {
            const trimmed = line.trim();
            if (/^\d+$/.test(trimmed) || !trimmed.startsWith('[[')) continue;

            try {
                const data = JSON.parse(trimmed);
                if (data.length > 0 && data[0].length > 2) {
                    const innerJson = data[0][2];
                    if (typeof innerJson === 'string') {
                        const inner = JSON.parse(innerJson);

                        // Extract conversation/response IDs
                        if (inner[1] && Array.isArray(inner[1]) && inner[1].length >= 2) {
                            if (inner[1][0] && String(inner[1][0]).startsWith('c_')) conversationId = inner[1][0];
                            if (inner[1][1] && String(inner[1][1]).startsWith('r_')) responseId = inner[1][1];
                        }

                        // Path 1: Standard [4][0][1][0]
                        if (inner[4]?.[0]?.[1]?.[0] && typeof inner[4][0][1][0] === 'string') {
                            fullText = inner[4][0][1][0];
                        }

                        // Path 2: Deep search
                        if (!fullText && Array.isArray(inner[4])) {
                            for (const chunk of inner[4]) {
                                if (!Array.isArray(chunk)) continue;
                                for (const part of chunk) {
                                    if (Array.isArray(part) && part[0] && typeof part[0] === 'string' && part[0].length > 20) {
                                        fullText = part[0];
                                        break;
                                    }
                                }
                                if (fullText) break;
                            }
                        }
                    }
                }
            } catch (_) { /* skip unparseable lines */ }
        }

        // Strip r_ prefix pollution
        if (fullText && /^r_[a-zA-Z0-9_]+\s/.test(fullText)) {
            fullText = fullText.replace(/^r_[a-zA-Z0-9_]+\s/, '');
        }

        return { text: fullText, conversationId, responseId };
    }

    async close() {
        await sessionManager.close();
        this._initialized = false;
    }
}

// Singleton
export const geminiEngine = new GeminiEngine();
