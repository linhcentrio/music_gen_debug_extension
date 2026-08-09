/**
 * Tạo nhạc qua API (StreamGenerate + batchexecute poll) — không gõ text / không DOM.
 * Capture music-gen-payload.txt: batchexecute bắt buộc có query source-path=/app/<id>.
 */
import { geminiEngine, extractUsercontentDownloadUrls, isValidUsercontentDownloadUrl } from './core/gemini-engine.js';
import { sessionManager } from './core/session-manager.js';
import { fetchUsercontentAsDataUrlInGeminiTab } from './usercontent-tab-fetch.js';
import { getMusicGenTemplateForGenre } from './music-gen-template-presets.js';
import { getGenrePresetById } from './music-genre-presets.js';

const GEMINI_BASE = 'https://gemini.google.com';
const BATCH_ENDPOINT = '/_/BardChatUi/data/batchexecute';

const BATCH_INNER_APYA6C = '[]';
const BATCH_INNER_ESY5D = '[[["bard_activity_enabled"]]]';
const BATCH_INNER_QPEBW = '[[[1,4],[6,6],[1,15]]]';

/** Poll batchexecute — cùng hàm trích URL như StreamGenerate (regex + JSON parse + lọc hợp lệ). */
function extractUrls(text) {
    if (!text) return [];
    return extractUsercontentDownloadUrls(text);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** capture: hNvQHb với ["c_<hex>",10,null,1,[1],[4],null,1] — c_ trùng id trong /app/<hex> */
function sourcePathToConversationId(sourcePath) {
    const m = (sourcePath || '').match(/\/app\/([a-f0-9]{8,})/i);
    return m ? `c_${m[1]}` : '';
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

function genUuidHeader() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
        return `["${crypto.randomUUID().toUpperCase()}",1]`;
    }
    const h = () => Math.random().toString(16).slice(2, 10).toUpperCase();
    return `["${h()}-${h().slice(0, 4)}-${h().slice(0, 4)}-${h().slice(0, 4)}-${h()}${h().slice(0, 4)}",1]`;
}

let _reqId = 200000;
function nextReqId() {
    _reqId += 100000;
    return _reqId;
}

/**
 * source-path cho batchexecute — bắt buộc /app/<id hex> để poll có body đủ (capture music-gen-payload).
 * Thử: pathname → link sidebar → sessionStorage (SPA đôi khi chỉ có /app).
 */
async function getGeminiAppSourcePath(onDebug) {
    const D = onDebug || (() => {});
    try {
        const tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
        const tab = tabs.find((t) => t.active) || tabs[0];
        if (tab?.id != null) {
            const [{ result: sp } = {}] = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                world: 'MAIN',
                func: () => {
                    const tryPath = (p) => {
                        if (!p || typeof p !== 'string') return null;
                        const m = p.match(/\/app\/([a-f0-9]{8,})/i);
                        return m ? `/app/${m[1]}` : null;
                    };
                    const path = window.location.pathname || '';
                    let hit = tryPath(path);
                    if (hit) return { sp: hit, from: `pathname:${path}` };
                    try {
                        const sel = document.querySelectorAll('a[href*="gemini.google.com"][href*="/app/"], a[href^="/app/"]');
                        for (const a of sel) {
                            try {
                                const u = new URL(a.href, window.location.origin);
                                hit = tryPath(u.pathname);
                                if (hit) return { sp: hit, from: `link:${u.pathname}` };
                            } catch (e) { /* ignore */ }
                        }
                    } catch (e) { /* ignore */ }
                    try {
                        for (let i = 0; i < sessionStorage.length; i++) {
                            const v = sessionStorage.getItem(sessionStorage.key(i)) || '';
                            const mm = v.match(/\/app\/([a-f0-9]{8,})/i);
                            if (mm) return { sp: `/app/${mm[1]}`, from: 'sessionStorage' };
                        }
                    } catch (e) { /* ignore */ }
                    return { sp: '/app', from: `pathname:${path || '(empty)'}` };
                },
            });
            if (sp?.sp && sp.sp !== '/app') {
                D(`source-path từ tab (${sp.from}): ${sp.sp}`);
                return sp.sp;
            }
            D(`Chưa có /app/<id> trong tab (${sp?.from || '—'}). Mở một cuộc chat (URL …/app/xxxxxxxx) rồi thử lại.`);
        }
        for (const t of tabs || []) {
            const u = t.url || '';
            const m = u.match(/gemini\.google\.com(?:\/u\/\d+)?\/app\/([a-f0-9]{8,})/i);
            if (m?.[1]) {
                D(`source-path từ tab.url: /app/${m[1]}`);
                return `/app/${m[1]}`;
            }
        }
    } catch (e) {
        D(`getGeminiAppSourcePath: ${e.message}`);
    }
    return '/app';
}

/**
 * Gửi prompt → StreamGenerate → tìm URL → poll batchexecute (có source-path) → tải file.
 * @param {{ streamTimeoutMs?: number, maxPollMs?: number, genreId?: string, tryLonger?: boolean, te6PollMs?: number, preStreamDelayMs?: number, longerPasses?: number, longerPassDelayMs?: number }} [opts]
 *   genreId: map tới templateId + asset gstatic (new_payload.txt — inner[0][0] + preset).
 *   tryLonger: gọi Te6DCf (1004 Longer) + poll URL mới — capture notes/te6dcf_refine_results.json (mặc định true).
 *   preStreamDelayMs: chờ trước StreamGenerate (sau GENERATE_MUSIC_PROMPT) để tránh rate limit [13].
 *   longerPasses: số vòng Te6 Longer tối đa (mặc định 3) — mỗi vòng có thể kéo dài bản nhạc thêm.
 *   longerPassDelayMs: nghỉ giữa các vòng Longer (mặc định 12s, tránh [13]).
 */
export async function generateMusicViaAPI(prompt, onDebug, opts = {}) {
    const D = (msg) => {
        if (onDebug) onDebug(msg);
        console.log('[MusicAPI]', msg);
    };

    D('Làm mới session từ tab Gemini (AT, BL, SID, cookie)…');
    try {
        await sessionManager.extractSession();
    } catch (e) {
        D(`extractSession lỗi: ${e.message}`);
        return { success: false, error: `Không lấy được session: ${e.message}` };
    }

    await geminiEngine.init();
    const session = await sessionManager.getSession();
    if (!session?.isValid()) {
        return { success: false, error: 'Session Gemini không hợp lệ — mở gemini.google.com (đăng nhập) rồi thử lại' };
    }

    let sourcePath = await getGeminiAppSourcePath(D);
    if (sourcePath === '/app') {
        D('Cảnh báo: source-path=/app — batchexecute thường chỉ trả vài trăm ký tự, không có link tải. Bắt buộc: mở cuộc chat trên Gemini (URL …/app/xxxxxxxx).');
    }
    D(`source-path batchexecute: ${sourcePath}`);

    D(`Session: bl=${session.blValue?.slice(0, 36)}… sid=${session.sessionId?.slice(0, 14)}…`);
    const tmpl = getMusicGenTemplateForGenre(opts.genreId || 'auto');
    D(`Music Gen payload: genreId=${opts.genreId || 'auto'} templateId=${tmpl.templateId} (inner[0][0]=prompt, như new_payload.txt)`);

    // ── Snapshot URL nhạc cũ đang có trên tab trước khi tạo bài mới ──
    // Mục đích: response StreamGenerate có thể chứa URL từ conversation cũ trong body
    // (context/history) → cần lọc bỏ để không lấy nhầm bài nhạc đã có sẵn.
    const preExistingUrls = new Set();
    try {
        const tabConvId = sourcePathToConversationId(sourcePath);
        if (tabConvId) {
            const innerH = JSON.stringify([tabConvId, 10, null, 1, [1], [4], null, 1]);
            const rawH = await sendBatchexecute(session, 'hNvQHb', innerH, sourcePath);
            const existing = extractUrls(rawH);
            for (const u of existing) {
                preExistingUrls.add(normalizeContributionUrl(u));
            }
            D(`Snapshot tab conversation: ${preExistingUrls.size} URL nhạc cũ đã ghi nhận (sẽ lọc bỏ sau StreamGenerate).`);
        }
    } catch (e) {
        D(`Snapshot URL cũ lỗi (không ảnh hưởng tạo nhạc): ${e.message}`);
    }

    geminiEngine.startChat();

    let effectivePrompt = String(prompt || '').trim();
    const genrePreset = getGenrePresetById(opts.genreId || 'auto');
    if (
        genrePreset.instrumentalOnly
        && !/instrumental\s*only|không\s*lời|no\s*vocals?|no\s*singing/i.test(effectivePrompt)
    ) {
        effectivePrompt = `Instrumental only — no vocals, no singing, no speech. ${effectivePrompt}`;
        D('Preset không lời (lofi/ambient/…): thêm cụm instrumental vào prompt gửi StreamGenerate.');
    }

    const musicTimeoutMs = Math.min(
        600000,
        Math.max(240000, Number(opts.streamTimeoutMs) || 300000),
    );
    D(`StreamGenerate (Music Gen): chờ tối đa ${musicTimeoutMs / 1000}s`);
    const preMs = Math.min(180000, Math.max(0, Number(opts.preStreamDelayMs) || 0));
    if (preMs > 0) {
        D(`Chờ ${Math.round(preMs / 1000)}s trước StreamGenerate (giảm rate limit [13] khi vừa gọi prompt JSON)…`);
        await sleep(preMs);
    }

    let hb = null;
    let result;
    try {
        hb = setInterval(() => {
            D('… vẫn đang chờ StreamGenerate (bình thường nếu tạo nhạc 1–3 phút)');
        }, 25000);
        result = await geminiEngine.sendPrompt(effectivePrompt, {
            retries: 5,
            timeoutMs: musicTimeoutMs,
            musicGen: true,
            musicGenreId: opts.genreId || 'auto',
        });
    } catch (e) {
        const msg = e?.name === 'AbortError'
            ? `StreamGenerate hết thời gian sau ${musicTimeoutMs / 1000}s — thử lại hoặc rút ngắn prompt`
            : e.message;
        D(`StreamGenerate lỗi: ${msg}`);
        return { success: false, error: `StreamGenerate: ${msg}` };
    } finally {
        if (hb) clearInterval(hb);
    }

    const chatSession = geminiEngine.currentSession;
    const convId = chatSession?.conversationId || '';
    const respId = chatSession?.responseId || '';
    const rcId = result.musicCardRcId || '';
    D(`Phản hồi: text=${(result.text || '').length} ký tự, URL trong body=${(result.mediaUrls || []).length}, conv=${convId?.slice(0, 14) || '—'}, resp=${respId?.slice(0, 14) || '—'}, rc=${rcId?.slice(0, 18) || '—'}`);

    let urls = result.mediaUrls || [];

    // ── Lọc bỏ URL nhạc cũ (snapshot trước StreamGenerate) ──
    if (urls.length > 0 && preExistingUrls.size > 0) {
        const before = urls.length;
        urls = urls.filter(u => !preExistingUrls.has(normalizeContributionUrl(u)));
        const removed = before - urls.length;
        if (removed > 0) {
            D(`Đã lọc bỏ ${removed}/${before} URL trùng với nhạc cũ trên tab (tránh lấy nhầm bài đang phát).`);
        }
    }

    if (urls.length > 0) {
        D('Đã có URL usercontent MỚI trong body StreamGenerate.');
        for (let i = 0; i < urls.length; i++) {
            D(`URL[${i}]: ${urls[i]}`);
        }
        const tryLonger = opts.tryLonger !== false;
        const te6PollMs = Math.min(240000, Math.max(30000, Number(opts.te6PollMs) || 120000));
        const longerPasses = Math.min(8, Math.max(1, Number(opts.longerPasses) || 3));
        const longerPassDelayMs = Math.min(120000, Math.max(5000, Number(opts.longerPassDelayMs) || 12000));
        if (tryLonger && convId && respId && rcId && String(rcId).startsWith('rc_')) {
            let prevSig = '';
            for (let pass = 0; pass < longerPasses; pass++) {
                if (pass > 0) {
                    D(`Te6 Longer — vòng ${pass + 1}/${longerPasses}, chờ ${Math.round(longerPassDelayMs / 1000)}s…`);
                    await sleep(longerPassDelayMs);
                }
                const merged = await tryTe6LongerAndPollForUrls(
                    session,
                    sourcePath,
                    convId,
                    respId,
                    rcId,
                    urls,
                    D,
                    te6PollMs,
                );
                if (!merged?.length) {
                    D(`Te6 vòng ${pass + 1}: không gộp thêm URL — dừng chuỗi Longer.`);
                    break;
                }
                const sig = merged.map(normalizeContributionUrl).sort().join('|');
                if (sig === prevSig) {
                    D('Te6: URL trùng vòng trước — dừng (server không còn bản mới).');
                    break;
                }
                prevSig = sig;
                urls = merged;
                D(`Sau Te6 vòng ${pass + 1}/${longerPasses}: ${urls.length} URL.`);
            }
        } else if (tryLonger) {
            D('Bỏ Te6DCf: thiếu conv/resp/rc hợp lệ trong body (cần rc_… trong StreamGenerate).');
        }
        // Lọc lại lần nữa sau Te6 (poll có thể gộp thêm URL cũ từ tab)
        if (preExistingUrls.size > 0) {
            const b2 = urls.length;
            urls = urls.filter(u => !preExistingUrls.has(normalizeContributionUrl(u)));
            if (b2 - urls.length > 0) {
                D(`Lọc bỏ thêm ${b2 - urls.length} URL cũ sau Te6 Longer.`);
            }
        }
        if (urls.length === 0) {
            D('Tất cả URL từ StreamGenerate + Te6 đều trùng nhạc cũ trên tab — server có thể chưa tạo bài mới. Chuyển sang poll.');
        } else {
            return await downloadBestMediaUrl(urls, D);
        }
    }

    const maxPollMs =
        opts.maxPollMs != null ? Math.min(300000, Number(opts.maxPollMs) || 210000) : 210000;
    D(`Chưa có URL trong StreamGenerate — poll batchexecute + PCck7e. Tối đa ~${Math.round(maxPollMs / 1000)}s.`);
    const pollStart = Date.now();
    let pollN = 0;

    while (Date.now() - pollStart < maxPollMs) {
        pollN++;
        const elapsed = ((Date.now() - pollStart) / 1000).toFixed(0);
        await sleep(pollN === 1 ? 3000 : 5000);

        let activeConv = convId;
        let activeSp = sourcePath;

        if (activeConv && activeConv.startsWith('c_')) {
            activeSp = '/app/' + activeConv.substring(2);
        } else {
            const spFresh = await getGeminiAppSourcePath(() => {});
            if (spFresh !== '/app' && spFresh !== sourcePath) {
                D(`Đã cập nhật source-path: ${sourcePath} → ${spFresh}`);
                sourcePath = spFresh;
                activeSp = spFresh;
            }
            activeConv = sourcePathToConversationId(activeSp);
        }

        if (activeConv) {
            try {
                const innerH = JSON.stringify([activeConv, 10, null, 1, [1], [4], null, 1]);
                const rawH = await sendBatchexecute(session, 'hNvQHb', innerH, activeSp);
                const uH = extractUrls(rawH);
                D(`poll #${pollN} (${elapsed}s) hNvQHb: ${rawH.length} chars, URL=${uH.length}`);
                if (uH.length > 0) {
                    urls = uH;
                    break;
                }
            } catch (e) {
                D(`poll #${pollN} hNvQHb: ${e.message}`);
            }
        }

        // music-gen-payload: PCck7e + ["r_<responseId>"] — poll trạng thái / URL sau tạo nhạc
        if (respId && String(respId).startsWith('r_')) {
            try {
                const innerPc = JSON.stringify([respId]);
                const rawPc = await sendBatchexecute(session, 'PCck7e', innerPc, activeSp);
                const uPc = extractUrls(rawPc);
                D(`poll #${pollN} (${elapsed}s) PCck7e: ${rawPc.length} chars, URL=${uPc.length}`);
                if (uPc.length > 0) {
                    urls = uPc;
                    break;
                }
            } catch (e) {
                D(`poll #${pollN} PCck7e: ${e.message}`);
            }
        }

        try {
            const rawA = await sendBatchexecute(session, 'aPya6c', BATCH_INNER_APYA6C, activeSp);
            const uA = extractUrls(rawA);
            D(`poll #${pollN} (${elapsed}s) aPya6c: ${rawA.length} chars, URL=${uA.length}`);
            if (uA.length > 0) {
                urls = uA;
                break;
            }
        } catch (e) {
            D(`poll #${pollN} aPya6c: ${e.message}`);
        }

        try {
            const rawE = await sendBatchexecute(session, 'ESY5D', BATCH_INNER_ESY5D, activeSp);
            const uE = extractUrls(rawE);
            D(`poll #${pollN} ESY5D: ${rawE.length} chars, URL=${uE.length}`);
            if (uE.length > 0) {
                urls = uE;
                break;
            }
        } catch (e) {
            D(`poll #${pollN} ESY5D: ${e.message}`);
        }

        if (pollN % 2 === 0) {
            try {
                const rawQ = await sendBatchexecute(session, 'qpEbW', BATCH_INNER_QPEBW, activeSp);
                const uQ = extractUrls(rawQ);
                D(`poll #${pollN} qpEbW: ${rawQ.length} chars, URL=${uQ.length}`);
                if (uQ.length > 0) {
                    urls = uQ;
                    break;
                }
            } catch (e) {
                D(`poll #${pollN} qpEbW: ${e.message}`);
            }
        }

        if (convId && respId && pollN % 4 === 0) {
            try {
                const followUp = await geminiEngine.sendPrompt('Cho tôi đường link tải file nhạc vừa tạo (nếu có).', {
                    retries: 0,
                    timeoutMs: 120000,
                });
                const fu = followUp.mediaUrls || [];
                D(`poll #${pollN} follow-up StreamGenerate: URL=${fu.length}`);
                if (fu.length > 0) {
                    urls = fu;
                    break;
                }
            } catch (e) {
                D(`poll #${pollN} follow-up: ${e.message}`);
            }
        }
    }

    if (urls.length === 0) {
        return {
            success: false,
            error:
                'Không lấy được URL file nhạc sau StreamGenerate (payload Music Gen) + poll (hNvQHb, PCck7e, aPya6c, ESY5D, qpEbW). Cần tab Gemini URL …/app/<hex>; nếu chỉ /app thì poll thường không có link contribution.',
            via: 'api-poll-timeout',
        };
    }

    // Lọc URL cũ cho kết quả poll
    if (preExistingUrls.size > 0) {
        const b3 = urls.length;
        urls = urls.filter(u => !preExistingUrls.has(normalizeContributionUrl(u)));
        if (b3 - urls.length > 0) {
            D(`Lọc bỏ ${b3 - urls.length} URL cũ từ kết quả poll.`);
        }
        if (urls.length === 0) {
            return {
                success: false,
                error: 'Poll chỉ tìm được URL nhạc cũ (trùng bài trên tab) — server chưa tạo bài mới.',
                via: 'api-poll-stale',
            };
        }
    }

    return await downloadBestMediaUrl(urls, D);
}

/** Chuẩn hoá URL để so sánh (bỏ escape thừa). */
function normalizeContributionUrl(u) {
    if (!u || typeof u !== 'string') return '';
    try {
        const s = u.trim().replace(/\\+$/, '').replace(/\\(.)/g, '$1');
        return new URL(s).href;
    } catch {
        return u.trim();
    }
}

/** Độ dài tham số c (blob) — khi không đo được bytes, blob dài hơn thường khớp bản render đầy đủ hơn. */
function contributionCParamLength(url) {
    try {
        return (new URL(url.replace(/\\+$/, '').trim()).searchParams.get('c') || '').length;
    } catch {
        return 0;
    }
}

/** Kích thước file (HEAD hoặc Range) — contribution URL đôi khi chỉ trả Content-Length khi có cookie đủ (include). */
async function probeUrlBytes(url, cookieHeader, sapisidHash, ua) {
    const base = {
        Accept: '*/*',
        Referer: 'https://gemini.google.com/',
        'User-Agent': ua,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        ...(sapisidHash ? { Authorization: `SAPISIDHASH ${sapisidHash}` } : {}),
    };
    const readLen = async (res, ac) => {
        if (!res || (!res.ok && res.status !== 206)) return null;
        const cr = res.headers.get('content-range');
        if (cr) {
            const m = cr.match(/\/(\d+)$/);
            if (m) {
                if (ac) ac.abort();
                return parseInt(m[1], 10);
            }
        }
        const cl = res.headers.get('content-length');
        if (cl && /^\d+$/.test(cl)) {
            const n = parseInt(cl, 10);
            if (ac) ac.abort();
            return n;
        }
        return null;
    };
    try {
        const h = await fetch(url, { method: 'HEAD', credentials: 'omit', mode: 'cors', headers: base });
        if (h.ok) {
            const n = await readLen(h, null);
            if (n != null && n > 0) return n;
        }
    } catch (_) { /* ignore */ }
    let ac = new AbortController();
    try {
        const r = await fetch(url, {
            method: 'GET',
            credentials: 'omit',
            mode: 'cors',
            headers: { ...base, Range: 'bytes=0-0' },
            signal: ac.signal,
        });
        const n = await readLen(r, ac);
        if (n != null && n > 0) return n;
    } catch (_) { /* ignore */ } finally {
        try { ac.abort(); } catch (_) { /* ignore */ }
    }
    ac = new AbortController();
    try {
        const r = await fetch(url, {
            method: 'GET',
            credentials: 'include',
            mode: 'cors',
            headers: {
                Accept: '*/*',
                Referer: 'https://gemini.google.com/',
                Range: 'bytes=0-0',
            },
            signal: ac.signal,
        });
        const n = await readLen(r, ac);
        if (n != null && n > 0) return n;
    } catch (_) { /* ignore */ } finally {
        try { ac.abort(); } catch (_) { /* ignore */ }
    }
    return null;
}

/**
 * Chọn một URL trong scored { u, n } — n: bytes (0 = probe thất bại).
 * orderRef: thứ tự xuất hiện trong API (sau Te6, URL sau thường là bản Longer/đầy đủ).
 */
function pickBestScoredMp3(scored, orderRef, D, logCtx) {
    const prefix = logCtx || '';
    const maxN = Math.max(0, ...scored.map((s) => s.n));
    const atMax = scored.filter((s) => s.n === maxN);
    if (maxN > 0 && atMax.length === 1) {
        D(`${prefix}Giữ ~${maxN} bytes.`);
        return atMax[0].u;
    }
    if (maxN > 0 && atMax.length > 1) {
        let best = atMax[0];
        for (const s of atMax) {
            if (orderRef.indexOf(s.u) > orderRef.indexOf(best.u)) best = s;
        }
        D(`${prefix}Trùng ~${maxN} bytes — ưu tiên URL sau trong luồng (thường Longer).`);
        return best.u;
    }
    const sorted = scored.slice().sort((a, b) => {
        const ld = contributionCParamLength(b.u) - contributionCParamLength(a.u);
        if (ld !== 0) return ld;
        return orderRef.indexOf(b.u) - orderRef.indexOf(a.u);
    });
    D(`${prefix}Không đo được kích thước (CORS) — chọn blob «c» lớn hơn, nếu vẫn hòa thì URL sau cùng (thường bản đầy đủ).`);
    return sorted[0].u;
}

function getFilenameExtFromUsercontentUrl(u) {
    try {
        const x = new URL(u.replace(/\\+$/, '').trim());
        const fn = x.searchParams.get('filename') || '';
        const m = fn.match(/\.([a-z0-9]+)$/i);
        return m ? m[1].toLowerCase() : '';
    } catch {
        return '';
    }
}

function getFilenameParamFromUsercontentUrl(u) {
    try {
        return new URL(u.replace(/\\+$/, '').trim()).searchParams.get('filename') || '';
    } catch {
        return '';
    }
}

/**
 * Cùng tên file .mp3 (khác tham số c) = thường preview vs Longer — chọn một URL (ưu tiên bytes, nếu không đo được thì URL sau / blob c dài hơn).
 * Giữ thứ tự Map theo lần đầu xuất hiện tên file trong luồng (không sort A–Z).
 * Sau đó downloadBestMediaUrl gọi pickSingleLargestMp3Url nếu còn nhiều tên .mp3 khác nhau — không ghép nối.
 */
async function resolveMp3UrlsForDownload(validUrls, cookieHeader, sapisidHash, ua, D) {
    const valid = (validUrls || []).filter(isValidUsercontentDownloadUrl);
    const seenNorm = new Set();
    const mp3List = [];
    for (const u of valid) {
        if (getFilenameExtFromUsercontentUrl(u) !== 'mp3') continue;
        const n = normalizeContributionUrl(u);
        if (seenNorm.has(n)) continue;
        seenNorm.add(n);
        mp3List.push(u.trim().replace(/\\+$/, ''));
    }
    const byFilename = new Map();
    for (const u of mp3List) {
        const fn = (getFilenameParamFromUsercontentUrl(u) || '').toLowerCase();
        const key = fn || `_noname_${byFilename.size}`;
        if (!byFilename.has(key)) byFilename.set(key, []);
        byFilename.get(key).push(u);
    }
    const resolved = [];
    for (const [fnKey, arr] of byFilename) {
        if (arr.length === 1) {
            resolved.push(arr[0]);
            continue;
        }
        const label = fnKey.startsWith('_noname_') ? '(không tên file)' : fnKey;
        D(`Nhiều URL .mp3 cùng tên "${label}" — một bản (probe hoặc heuristics), không ghép nối.`);
        const scored = await Promise.all(
            arr.map(async (u) => ({
                u,
                n: (await probeUrlBytes(u, cookieHeader, sapisidHash, ua)) ?? 0,
            })),
        );
        resolved.push(pickBestScoredMp3(scored, arr, D, ''));
    }
    return resolved;
}

/** Nhiều tên .mp3 khác nhau sau lọc — một bản (bytes > 0, hoặc heuristics nếu probe = 0). */
async function pickSingleLargestMp3Url(mp3Urls, cookieHeader, sapisidHash, ua, D) {
    const arr = (mp3Urls || []).filter(Boolean);
    if (arr.length === 0) return null;
    if (arr.length === 1) return arr[0];
    D('Nhiều tên file .mp3 — chọn một bản tải (không ghép WAV).');
    const scored = await Promise.all(
        arr.map(async (u) => ({
            u,
            n: (await probeUrlBytes(u, cookieHeader, sapisidHash, ua)) ?? 0,
        })),
    );
    return pickBestScoredMp3(scored, arr, D, '');
}

/**
 * Te6DCf + [[conv,resp],[rc,1004]] — notes/known_state.json action 1004 = Longer.
 * Poll batchexecute cho đến khi có URL contribution chưa thấy trước đó.
 */
async function tryTe6LongerAndPollForUrls(session, sourcePath, convId, respId, rcId, initialUrls, D, maxPollMs) {
    const prev = new Set((initialUrls || []).map(normalizeContributionUrl));
    let activeSp = sourcePath;
    if (convId && convId.startsWith('c_')) {
        activeSp = `/app/${convId.substring(2)}`;
    }

    try {
        const inner = JSON.stringify([[convId, respId], [rcId, 1004]]);
        const raw = await sendBatchexecute(session, 'Te6DCf', inner, activeSp);
        D(`Te6DCf (Longer) đã gửi — phản hồi ${raw.length} ký tự`);
    } catch (e) {
        D(`Te6DCf lỗi: ${e.message}`);
        return null;
    }

    const pollStart = Date.now();
    let pollN = 0;
    while (Date.now() - pollStart < maxPollMs) {
        pollN++;
        await sleep(pollN === 1 ? 3500 : 4500);

        let iterConv = convId;
        let iterSp = activeSp;
        if (!iterConv) {
            const spFresh = await getGeminiAppSourcePath(() => {});
            if (spFresh !== '/app') iterSp = spFresh;
            iterConv = sourcePathToConversationId(iterSp);
        }

        const collected = [];
        if (iterConv) {
            try {
                const innerH = JSON.stringify([iterConv, 10, null, 1, [1], [4], null, 1]);
                const rawH = await sendBatchexecute(session, 'hNvQHb', innerH, iterSp);
                collected.push(...extractUrls(rawH));
            } catch (e) {
                D(`Te6 poll hNvQHb: ${e.message}`);
            }
        }
        if (respId && String(respId).startsWith('r_')) {
            try {
                const innerPc = JSON.stringify([respId]);
                const rawPc = await sendBatchexecute(session, 'PCck7e', innerPc, iterSp);
                collected.push(...extractUrls(rawPc));
            } catch (e) {
                D(`Te6 poll PCck7e: ${e.message}`);
            }
        }
        try {
            const rawA = await sendBatchexecute(session, 'aPya6c', BATCH_INNER_APYA6C, iterSp);
            collected.push(...extractUrls(rawA));
        } catch (e) {
            D(`Te6 poll aPya6c: ${e.message}`);
        }

        const seen = new Set();
        const uniq = [];
        for (const u of collected) {
            if (!isValidUsercontentDownloadUrl(u)) continue;
            const n = normalizeContributionUrl(u);
            if (seen.has(n)) continue;
            seen.add(n);
            uniq.push(u.trim().replace(/\\+$/, ''));
        }

        let hasNew = false;
        for (const u of uniq) {
            if (!prev.has(normalizeContributionUrl(u))) {
                hasNew = true;
                break;
            }
        }
        if (hasNew) {
            const merged = [...initialUrls.map((u) => u.trim().replace(/\\+$/, ''))];
            for (const u of uniq) {
                if (!merged.some((m) => normalizeContributionUrl(m) === normalizeContributionUrl(u))) merged.push(u);
            }
            D(`Te6 poll #${pollN}: tìm thấy URL mới (gộp ${merged.length} link).`);
            return merged;
        }
        if (pollN % 3 === 0) {
            D(`Te6 poll #${pollN}: chưa có URL mới…`);
        }
    }
    return null;
}

/**
 * So sánh HEAD/Range — ưu tiên file lớn hơn; nếu không đo được thì .mp4 trước .mp3 (cùng stem).
 */
async function pickBestUsercontentUrl(validUrls, cookieHeader, sapisidHash, ua, D) {
    const filtered = (validUrls || []).filter(isValidUsercontentDownloadUrl).map((u) => u.trim().replace(/\\+$/, ''));
    const audioLike = filtered.filter((u) => {
        const e = getFilenameExtFromUsercontentUrl(u);
        return e && !['vtt', 'srt', 'txt', 'json'].includes(e);
    });
    const pool = audioLike.length ? audioLike : filtered;
    if (pool.length === 0) return null;
    if (pool.length === 1) return pool[0];

    const sizes = await Promise.all(
        pool.map(async (u) => ({ u, n: await probeUrlBytes(u, cookieHeader, sapisidHash, ua) })),
    );
    const ok = sizes.filter((x) => x.n != null && x.n > 0);
    if (ok.length) {
        ok.sort((a, b) => b.n - a.n);
        D(`Ưu tiên URL theo kích thước: ${ok[0].n} bytes (${getFilenameExtFromUsercontentUrl(ok[0].u)})`);
        return ok[0].u;
    }
    const mp4 = pool.find((u) => getFilenameExtFromUsercontentUrl(u) === 'mp4');
    if (mp4) {
        D('Không đo được Content-Length — ưu tiên .mp4 hơn .mp3');
        return mp4;
    }
    return pool[0];
}

/** Gộp cookie cho domain usercontent + cookie đăng nhập Google từ session (SW thường thiếu một phía). */
async function buildCookieHeaderForDownloadUrl(targetUrl) {
    const byName = new Map();
    const addLine = (line) => {
        if (!line) return;
        for (const part of line.split(';')) {
            const p = part.trim();
            const eq = p.indexOf('=');
            if (eq > 0) byName.set(p.slice(0, eq), p.slice(eq + 1));
        }
    };
    addLine(sessionManager.buildCookieHeader());
    try {
        const list = await chrome.cookies.getAll({ url: targetUrl });
        for (const c of list) {
            byName.set(c.name, c.value);
        }
    } catch (_) { /* ignore */ }
    if (byName.size === 0) return '';
    return [...byName.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function looksLikeHtmlBuffer(buf) {
    const a = new Uint8Array(buf.slice(0, 128));
    let s = 0;
    if (a[0] === 0xef && a[1] === 0xbb && a[2] === 0xbf) s = 3;
    const head = new TextDecoder('utf-8', { fatal: false }).decode(a.slice(s)).trimStart();
    return head.startsWith('<!') || head.toLowerCase().startsWith('<html');
}

function isBinaryMediaBuffer(buf) {
    if (buf.byteLength < 12) return false;
    const x = new Uint8Array(buf);
    if (x[4] === 0x66 && x[5] === 0x74 && x[6] === 0x79 && x[7] === 0x70) return true;
    if (x[0] === 0x49 && x[1] === 0x44 && x[2] === 0x33) return true;
    if (x[0] === 0xff && (x[1] & 0xe0) === 0xe0) return true;
    if (x[0] === 0x4f && x[1] === 0x67 && x[2] === 0x67 && x[3] === 0x53) return true;
    if (x[0] === 0x52 && x[1] === 0x49 && x[2] === 0x46 && x[3] === 0x46) return true;
    return false;
}

/** Chuẩn hoá MIME từ header; không tin text/html là nhạc. */
function normalizeMediaMime(ctHeader) {
    const ct = (ctHeader || '').split(';')[0].trim().toLowerCase();
    if (!ct || ct.includes('text/html') || ct.startsWith('text/')) return 'video/mp4';
    return ctHeader.split(';')[0].trim() || 'video/mp4';
}

/**
 * Thử tải trong SW; chỉ thành công nếu buffer là MP4/MP3/OGG/WAV (không phải HTML 200).
 */
async function tryDownloadInServiceWorker(url, cookieHeader, sapisidHash, ua, D) {
    const baseNoAuth = {
        Accept: '*/*',
        'Accept-Language': 'vi,en-US;q=0.9,en;q=0.8',
        Referer: 'https://gemini.google.com/',
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'same-site',
        'User-Agent': ua,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
    };

    const tryFetchOmit = async (headers) =>
        fetch(url, { method: 'GET', credentials: 'omit', mode: 'cors', headers });

    const attempts = [
        async () => {
            D(`SW fetch: cookie thủ công (${cookieHeader ? cookieHeader.length : 0} ký tự)`);
            return tryFetchOmit(baseNoAuth);
        },
        async () => {
            if (!sapisidHash) return null;
            D('SW fetch: thêm SAPISIDHASH');
            return tryFetchOmit({
                ...baseNoAuth,
                Authorization: `SAPISIDHASH ${sapisidHash}`,
            });
        },
        async () => {
            D('SW fetch: credentials include (tối giản header)');
            return fetch(url, {
                method: 'GET',
                credentials: 'include',
                mode: 'cors',
                headers: { Accept: '*/*', Referer: 'https://gemini.google.com/' },
            });
        },
    ];

    for (const run of attempts) {
        let res;
        try {
            res = await run();
        } catch (e) {
            D(`SW fetch lỗi: ${e.message}`);
            continue;
        }
        if (!res || !res.ok) {
            if (res) {
                const t = await res.text().catch(() => '');
                D(`SW HTTP ${res.status}: ${t.slice(0, 120)}`);
            }
            continue;
        }
        const buf = await res.arrayBuffer();
        const rawCt = res.headers.get('content-type') || '';
        if (rawCt.includes('text/html') || looksLikeHtmlBuffer(buf)) {
            D(`SW nhận HTML (${buf.byteLength} bytes) — bỏ qua, thử cách khác`);
            continue;
        }
        if (!isBinaryMediaBuffer(buf)) {
            D(`SW dữ liệu không giống MP4/MP3 (${buf.byteLength} bytes) — thử cách khác`);
            continue;
        }
        if (buf.byteLength < 500) {
            D('SW phản hồi quá nhỏ');
            continue;
        }
        const mime = normalizeMediaMime(rawCt);
        D(`SW OK: ${buf.byteLength} bytes, ${mime}`);
        return { ok: true, base64: `data:${mime};base64,${ab2b64(buf)}`, via: 'api-usercontent-sw' };
    }
    return { ok: false };
}

/** Tải một URL → data URL (SW rồi tab Gemini). Nhận cookie/sapisid/ua sẵn để tránh build lại mỗi chunk. */
async function downloadOneUrlToDataUrl(urlRaw, D, shared) {
    const ua = shared?.ua || (typeof navigator !== 'undefined' && navigator.userAgent
        ? navigator.userAgent
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');
    let urlHref = urlRaw.trim().replace(/\\+$/, '');
    try {
        urlHref = new URL(urlHref).href;
    } catch (e) {
        return { success: false, error: `URL không hợp lệ: ${e.message}` };
    }
    const cookieHeader = shared?.cookieHeader ?? await buildCookieHeaderForDownloadUrl(urlHref);
    const sapisidHash = shared?.sapisidHash ?? await sessionManager.buildSapisidHash();
    const sw = await tryDownloadInServiceWorker(urlHref, cookieHeader, sapisidHash, ua, D);
    if (sw.ok) return { success: true, base64: sw.base64, via: sw.via };
    D('Service worker không tải được chunk — thử tab Gemini…');
    const tabResult = await fetchUsercontentAsDataUrlInGeminiTab(urlHref, D);
    if (tabResult?.ok && tabResult.dataUrl) {
        return { success: true, base64: tabResult.dataUrl, via: tabResult.via || 'usercontent-tab-context' };
    }
    return { success: false, error: tabResult?.error || 'Không tải được chunk' };
}

async function downloadBestMediaUrl(urls, D) {
    const valid = (urls || []).filter(isValidUsercontentDownloadUrl);
    if (valid.length === 0) {
        D('Không có URL contribution.usercontent hợp lệ (cần …/download?c=<blob dài> — không chấp nhận …/download?c).');
        return { success: false, error: 'URL tải nhạc không hợp lệ hoặc thiếu tham số c', via: 'download-error' };
    }

    const ua = typeof navigator !== 'undefined' && navigator.userAgent
        ? navigator.userAgent
        : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    const probeBase = valid[0].trim().replace(/\\+$/, '');
    const cookieHeader = await buildCookieHeaderForDownloadUrl(probeBase);
    const sapisidHash = await sessionManager.buildSapisidHash();
    const shared = { cookieHeader, sapisidHash, ua };

    const mp3Chunks = await resolveMp3UrlsForDownload(valid, cookieHeader, sapisidHash, ua, D);
    if (mp3Chunks.length > 0) {
        const bestMp3 = await pickSingleLargestMp3Url(mp3Chunks, cookieHeader, sapisidHash, ua, D);
        let url = (bestMp3 || mp3Chunks[0]).trim().replace(/\\+$/, '');
        try {
            url = new URL(url).href;
        } catch (e) {
            D(`URL .mp3 không hợp lệ: ${e.message}`);
            return { success: false, error: 'URL usercontent .mp3 không parse được', via: 'download-error' };
        }
        D(`Tải một file .mp3 đã chọn (${url.length} ký tự trong URL).`);
        const one = await downloadOneUrlToDataUrl(url, D, shared);
        if (one.success) {
            return { success: true, base64: one.base64, via: one.via || 'api-usercontent-sw' };
        }
        return {
            success: false,
            error: one.error || 'Không tải được file .mp3 — giữ tab Gemini mở và đăng nhập.',
            via: 'download-error',
        };
    }

    const picked = await pickBestUsercontentUrl(valid, cookieHeader, sapisidHash, ua, D);
    let url = (picked || valid[0]).trim().replace(/\\+$/, '');
    try {
        url = new URL(url).href;
    } catch (e) {
        D(`URL không hợp lệ: ${e.message} — raw: ${valid[0].slice(0, 200)}`);
        return { success: false, error: 'URL usercontent không parse được', via: 'download-error' };
    }
    D(`Tải file đã chọn (${url.length} chars): ${url}`);

    const one = await downloadOneUrlToDataUrl(url, D, shared);
    if (one.success) {
        return { success: true, base64: one.base64, via: one.via || 'api-usercontent-sw' };
    }
    return {
        success: false,
        error: one.error || 'Không tải được file — giữ tab Gemini mở và đăng nhập.',
        via: 'download-error',
    };
}

/**
 * Tham số thứ 2 trong f.req là chuỗi JSON (đúng format trình duyệt).
 */
function batchSecondArg(innerJsonString) {
    try {
        const parsed = JSON.parse(innerJsonString);
        return JSON.stringify(parsed);
    } catch {
        return innerJsonString;
    }
}

async function sendBatchexecute(session, rpcId, innerJsonString, sourcePath) {
    const url = new URL(`${GEMINI_BASE}${session.accountPrefix || ''}${BATCH_ENDPOINT}`);
    url.searchParams.set('rpcids', rpcId);
    url.searchParams.set('source-path', sourcePath || '/app');
    url.searchParams.set('bl', session.blValue);
    url.searchParams.set('f.sid', session.sessionId || '');
    url.searchParams.set('hl', 'vi');
    url.searchParams.set('_reqid', String(nextReqId()));
    url.searchParams.set('rt', 'c');

    const second = batchSecondArg(innerJsonString);
    const body = `f.req=${encodeURIComponent(
        JSON.stringify([[[rpcId, second, null, 'generic']]]),
    )}&at=${encodeURIComponent(session.atValue || '')}&`;

    const sapisidHash = await sessionManager.buildSapisidHash();
    const headers = {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        'X-Same-Domain': '1',
        Origin: GEMINI_BASE,
        Referer: `${GEMINI_BASE}/`,
        'x-goog-ext-525001261-jspb': '[1,null,null,null,null,null,null,null,[4]]',
        'x-goog-ext-525005358-jspb': genUuidHeader(),
        'x-goog-ext-73010989-jspb': '[0]',
    };
    if (sapisidHash) headers.Authorization = `SAPISIDHASH ${sapisidHash}`;
    const cookieHeader = sessionManager.buildCookieHeader();
    if (cookieHeader) headers.Cookie = cookieHeader;

    const res = await fetch(url.toString(), {
        method: 'POST',
        headers,
        body,
        credentials: 'include',
    });
    if (!res.ok) throw new Error(`batchexecute HTTP ${res.status}`);
    return await res.text();
}

export const tryFetchAudioFromStreamGenerate = generateMusicViaAPI;
