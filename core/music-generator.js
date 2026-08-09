/**
 * Tạo nhạc qua giao diện chat Gemini Web — chỉ inject vào tab Gemini đang mở (giống capture payload).
 * ISOLATED bridge (log) → MAIN (hook fetch usercontent, gõ text, Send).
 */
const GEMINI_HOST = 'gemini.google.com';

export class MusicGenerator {
    /**
     * @param {string} musicPrompt — nội dung gửi vào ô chat
     * @param {{ onDebug?: (line: string) => void, existingTabId: number }} options — bắt buộc tab Gemini
     * @returns {Promise<{ success: boolean, base64?: string, error?: string, debugLogs: string[], via?: string }>}
     */
    static async generateAudio(musicPrompt, options = {}) {
        const onDebug = typeof options.onDebug === 'function' ? options.onDebug : () => {};
        const tabId = options.existingTabId;
        const outerLogs = [];
        const L = (msg) => {
            const line = `[SW ${new Date().toISOString()}] ${msg}`;
            outerLogs.push(line);
            onDebug(line);
            console.log('[MusicDbg]', msg);
        };

        if (tabId == null || Number.isNaN(Number(tabId))) {
            return {
                success: false,
                error: 'Chưa chọn tab Gemini — mở https://gemini.google.com/app và bấm làm mới tab trong side panel',
                debugLogs: outerLogs,
                via: 'no-tab',
            };
        }

        return new Promise((resolve) => {
            const finish = (payload) => {
                resolve({
                    success: !!payload.success,
                    base64: payload.base64,
                    error: payload.error,
                    debugLogs: outerLogs,
                    via: payload.via,
                });
            };

            let isResolved = false;

            const cleanup = () => {
                clearTimeout(watchdog);
            };

            const watchdog = setTimeout(() => {
                if (!isResolved) {
                    isResolved = true;
                    L('⏱ Timeout 120s (service worker) — tab Gemini không đóng');
                    finish({ success: false, error: 'Music generation timeout (120s)', via: 'sw-timeout' });
                }
            }, 120000);

            chrome.tabs.get(tabId, (tab) => {
                if (chrome.runtime.lastError || !tab) {
                    L(`tabs.get lỗi: ${chrome.runtime.lastError?.message || 'no tab'}`);
                    clearTimeout(watchdog);
                    finish({ success: false, error: chrome.runtime.lastError?.message || 'Tab không tồn tại', via: 'tab-missing' });
                    return;
                }

                const url = tab.url || '';
                if (!url.includes(GEMINI_HOST)) {
                    L(`URL không phải Gemini: ${url.slice(0, 120)}`);
                    clearTimeout(watchdog);
                    finish({
                        success: false,
                        error: 'Tab hiện tại không phải gemini.google.com — chuyển đúng tab rồi thử lại',
                        via: 'bad-url',
                    });
                    return;
                }

                L(`Dùng tab Gemini tabId=${tabId} url=${url.slice(0, 100)}… (không đóng tab)`);

                const doInject = () => {
                    chrome.tabs.get(tabId, (t2) => {
                        if (chrome.runtime.lastError || !t2) {
                            if (!isResolved) {
                                isResolved = true;
                                L(`Tab ${tabId} đã đóng trước inject`);
                                clearTimeout(watchdog);
                                finish({ success: false, error: 'Tab đã bị đóng trước khi inject', via: 'tab-gone' });
                            }
                            return;
                        }

                        L('inject 1/2: bridge ISOLATED');
                        chrome.scripting.executeScript({
                            target: { tabId },
                            world: 'ISOLATED',
                        func: () => {
                            if (!window.__mdbgBridge) {
                                window.__mdbgBridge = true;
                                document.addEventListener('music-dbg-log', (ev) => {
                                    try {
                                        chrome.runtime.sendMessage({ type: 'MUSIC_DBG_PAGE', line: String(ev?.detail ?? '') });
                                    } catch (_) {}
                                });
                            }
                            if (!window.__mdbgFetchBridge) {
                                window.__mdbgFetchBridge = true;
                                document.addEventListener('music-dbg-fetch', (ev) => {
                                    const d = ev.detail || {};
                                    const { url, id } = d;
                                    if (!url || !id) return;
                                    try {
                                        chrome.runtime.sendMessage({ type: 'FETCH_USERCONTENT_BLOB', url }, (res) => {
                                            if (chrome.runtime.lastError) {
                                                document.dispatchEvent(
                                                    new CustomEvent('music-dbg-fetch-result', {
                                                        bubbles: true,
                                                        detail: { id, ok: false, error: chrome.runtime.lastError.message },
                                                    }),
                                                );
                                                return;
                                            }
                                            document.dispatchEvent(
                                                new CustomEvent('music-dbg-fetch-result', { bubbles: true, detail: { id, ...res } }),
                                            );
                                        });
                                    } catch (e) {
                                        document.dispatchEvent(
                                            new CustomEvent('music-dbg-fetch-result', {
                                                bubbles: true,
                                                detail: { id, ok: false, error: e.message || String(e) },
                                            }),
                                        );
                                    }
                                });
                            }
                        },
                        }).then(() => {
                            L('bridge OK — inject 2/2: MAIN');
                            return chrome.scripting.executeScript({
                                target: { tabId },
                                world: 'MAIN',
                                args: [{ promptText: musicPrompt }],
                                func: injectedMain,
                            });
                        }).then((results) => {
                            clearTimeout(watchdog);
                            const raw = results?.[0]?.result;
                            if (!raw) {
                                L('inject MAIN: result rỗng');
                                if (!isResolved) {
                                    isResolved = true;
                                    cleanup();
                                    finish({ success: false, error: 'Inject trả về rỗng', via: 'no-result' });
                                }
                                return;
                            }
                            (raw.debugLogs || []).forEach((line) => {
                                outerLogs.push(line);
                                onDebug(line);
                            });
                            if (!isResolved) {
                                isResolved = true;
                                cleanup();
                                if (raw.success && raw.base64) {
                                    L(`OK via=${raw.via}`);
                                    finish({ success: true, base64: raw.base64, via: raw.via });
                                } else {
                                    L(`FAIL: ${raw.error || 'unknown'} (via=${raw.via})`);
                                    finish({ success: false, error: raw.error || 'Unknown', via: raw.via });
                                }
                            }
                        }).catch((e) => {
                            clearTimeout(watchdog);
                            if (!isResolved) {
                                isResolved = true;
                                L(`inject lỗi: ${e.message}`);
                                cleanup();
                                finish({ success: false, error: e.message, via: 'inject-error' });
                            }
                        });
                    });
                };

                if (tab.status === 'complete') {
                    L('Tab đã complete — chờ 2s (SPA) rồi inject');
                    setTimeout(doInject, 2000);
                } else {
                    L(`Tab đang ${tab.status} — chờ complete…`);
                    const listener = (uId, info) => {
                        if (uId !== tabId || info.status !== 'complete') return;
                        chrome.tabs.onUpdated.removeListener(listener);
                        L('Tab load complete — chờ 3s SPA rồi inject');
                        setTimeout(doInject, 3000);
                    };
                    chrome.tabs.onUpdated.addListener(listener);
                }
            });
        });
    }
}

// ═══════════════════════════════════════════════════════════════════
// Hàm inject vào MAIN world của trang Gemini Web
// ═══════════════════════════════════════════════════════════════════
function injectedMain(opts) {
    const { promptText } = opts;
    const logs = [];
    const P = (msg) => {
        const line = `[PAGE ${new Date().toISOString()}] ${msg}`;
        logs.push(line);
        console.log('[MusicDbg PAGE]', msg);
        try { document.dispatchEvent(new CustomEvent('music-dbg-log', { bubbles: true, detail: line })); } catch (_) {}
    };

    return new Promise((resolveInjected) => {
        P(`Injected MAIN | href=${location.href} | title=${document.title}`);
        P(`promptText length=${promptText?.length ?? 0}`);

        let hasResolved = false;
        const done = (payload) => {
            if (hasResolved) return;
            hasResolved = true;
            P(`done: success=${!!payload.success} via=${payload.via || '?'} error=${payload.error || ''}`);
            resolveInjected({ ...payload, debugLogs: logs });
        };

        // ── Hook fetch: log ALL + intercept audio download ──
        const _fetch = window.fetch;
        let streamGenCount = 0;
        let batchExecCount = 0;
        window.fetch = async function (...args) {
            let url = '';
            try {
                url = args[0] instanceof Request ? args[0].url : (typeof args[0] === 'string' ? args[0] : '');
            } catch (_) {}

            if (url) {
                if (url.includes('StreamGenerate')) {
                    streamGenCount++;
                    P(`fetch StreamGenerate #${streamGenCount}`);
                } else if (url.includes('batchexecute')) {
                    batchExecCount++;
                    if (batchExecCount <= 5) P(`fetch batchexecute #${batchExecCount}`);
                } else if (url.includes('usercontent') || url.includes('/download')) {
                    P(`fetch media/download → ${url.slice(0, 200)}`);
                }
                // Log mọi request liên quan gemini (bỏ analytics)
                if (url.includes('gemini.google.com') && !url.includes('analytics') && !url.includes('log?')) {
                    P(`fetch gemini → ${url.slice(0, 200)}`);
                }
            }

            if (url && url.includes('contribution.usercontent.google.com/download')) {
                P(`MATCH usercontent (page fetch — chỉ log; tải file qua service worker trong grabBlob): ${url.slice(0, 220)}`);
            }

            return _fetch.apply(this, args);
        };

        // ── Tìm editor + gõ text + bấm Send ──
        let pollN = 0;
        const pollMs = 1500;
        const maxPollMs = 30000;

        const poller = setInterval(() => {
            pollN++;
            const elapsed = pollN * pollMs;

            // Log mỗi 5 lần hoặc lần đầu
            if (pollN === 1 || pollN % 5 === 0) {
                P(`poll #${pollN} (${(elapsed / 1000).toFixed(1)}s) — tìm editor…`);
                // Snapshot DOM cho debug
                const editors = document.querySelectorAll('[contenteditable="true"]');
                const buttons = document.querySelectorAll('button');
                P(`  contenteditable: ${editors.length} | buttons: ${buttons.length}`);
                if (editors.length) {
                    [...editors].slice(0, 3).forEach((el, i) =>
                        P(`  editor[${i}]: tag=${el.tagName} class="${(el.className || '').slice(0, 80)}" parent=${el.parentElement?.tagName}`),
                    );
                }
            }

            if (elapsed > maxPollMs) {
                clearInterval(poller);
                // Dump tất cả button aria-labels
                const allBtns = [...document.querySelectorAll('button')];
                P(`Timeout tìm editor 30s. Buttons dump (${allBtns.length}):`);
                allBtns.slice(0, 20).forEach((b, i) =>
                    P(`  btn[${i}]: aria="${b.getAttribute('aria-label') || ''}" class="${(b.className || '').slice(0, 60)}" disabled=${b.disabled} text="${(b.textContent || '').slice(0, 30)}"`),
                );
                done({ success: false, error: `Chat editor không thấy sau 30s | URL=${location.href}`, via: 'ui-timeout' });
                return;
            }

            const editor =
                findMainChatEditor() ||
                document.querySelector('.ql-editor[contenteditable="true"]') ||
                document.querySelector('rich-textarea [contenteditable="true"]') ||
                document.querySelector('[contenteditable="true"][role="textbox"]');

            if (!editor) return;

            // Tìm Send button — hỗ trợ cả EN và VI
            const sendBtn = findSendButton();
            if (!sendBtn) {
                if (pollN === 1) P('editor OK nhưng chưa tìm thấy Send button — chờ tiếp…');
                return;
            }

            clearInterval(poller);
            P(`editor: tag=${editor.tagName} class="${(editor.className || '').slice(0, 80)}"`);
            P(`sendBtn: aria="${sendBtn.getAttribute('aria-label') || ''}" disabled=${sendBtn.disabled}`);

            try {
                typeText(editor, promptText);
            } catch (err) {
                P(`typeText lỗi: ${err && err.message ? err.message : err}`);
                done({ success: false, error: 'Không nhập được nội dung vào ô chat', via: 'type-error' });
                return;
            }

            // Kiểm tra editor thực sự có nội dung
            const editorText = (editor.textContent || '').trim();
            P(`editorText after typeText: "${editorText.slice(0, 80)}…" (${editorText.length} ký tự)`);
            if (editorText.length < 5) {
                P('Editor gần rỗng — prompt chưa nhập được!');
                done({ success: false, error: 'typeText chạy nhưng editor vẫn rỗng (TrustedHTML / Quill không nhận)', via: 'empty-editor' });
                return;
            }

            // Snapshot media trước khi gửi — loại element cũ
            const preExistingSrcs = new Set();
            document.querySelectorAll('audio[src], video[src]').forEach((el) => {
                if (el.src) preExistingSrcs.add(el.src);
            });
            P(`preExistingSrcs: ${preExistingSrcs.size} media elements đã có sẵn`);

            // Chờ SPA update state → bấm Send
            setTimeout(() => {
                const btn2 = findSendButton();
                if (btn2) {
                    P(`Send button found (lần 2): disabled=${btn2.disabled}`);
                    btn2.click();
                    P('Send CLICKED ✓');
                } else {
                    P('Send button biến mất — thử Enter');
                    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
                    P('Enter dispatched');
                }

                P('Bắt đầu chờ audio (MutationObserver + poll)…');
                waitForAudio(preExistingSrcs);
            }, 1500);
        }, pollMs);

        /**
         * Ưu tiên ô chat chính — tránh ô "Mô tả bản nhạc của bạn" (chế độ Tạo nhạc riêng).
         */
        function findMainChatEditor() {
            const candidates = [...document.querySelectorAll('.ql-editor[contenteditable="true"]')];
            if (!candidates.length) return null;

            const isMusicDescriptionBox = (el) => {
                const ph = (el.getAttribute('data-placeholder') || '').toLowerCase();
                if (ph.includes('mô tả bản nhạc') || ph.includes('describe your music')) return true;
                const lab = (el.closest('[aria-label]') || el)?.getAttribute?.('aria-label') || '';
                if (lab.toLowerCase().includes('music') && lab.toLowerCase().includes('describ')) return true;
                return false;
            };

            const chatFirst = candidates.filter((el) => !isMusicDescriptionBox(el));
            const pool = chatFirst.length ? chatFirst : candidates;
            const inFooter = pool.find((el) => el.closest('footer'));
            if (inFooter) {
                P('findMainChatEditor: chọn ql-editor trong footer (chat chính)');
                return inFooter;
            }
            const last = pool[pool.length - 1];
            P(`findMainChatEditor: chọn ql-editor #${pool.indexOf(last)} / ${pool.length} (bỏ qua ô mô tả nhạc nếu phân biệt được)`);
            return last;
        }

        // ── Tìm Send button (EN + VI locale) ──
        function findSendButton() {
            // Gemini Web 2026: aria-label có thể là "Send message", "Gửi", "Gửi tin nhắn", etc.
            const selectors = [
                'button[aria-label*="Send"]',
                'button[aria-label*="Gửi"]',
                'button[aria-label*="send"]',
                'button[data-tooltip*="Send"]',
                'button[data-tooltip*="Gửi"]',
                'button.send-button',
                'button.send-button-container',
            ];
            for (const sel of selectors) {
                const el = document.querySelector(sel);
                if (el) return el;
            }
            // Fallback: tìm button có mat-icon "send"
            const allBtns = document.querySelectorAll('button');
            for (const b of allBtns) {
                const icon = b.querySelector('mat-icon, .material-icons, .mat-icon');
                if (icon && /send/i.test(icon.textContent)) return b;
            }
            return null;
        }

        /**
         * Nhập text vào Quill editor — tránh innerHTML (TrustedHTML CSP).
         * Ưu tiên: selectAll+delete → execCommand('insertText')
         * Fallback 1: Quill Delta API trực tiếp
         * Fallback 2: textContent + sự kiện
         * Fallback 3: ClipboardEvent paste
         */
        function typeText(editor, text) {
            if (!text) throw new Error('promptText rỗng');
            editor.focus();

            // 1) Xoá nội dung cũ bằng Selection API (không cần innerHTML)
            const sel = window.getSelection();
            if (sel) {
                const range = document.createRange();
                range.selectNodeContents(editor);
                sel.removeAllRanges();
                sel.addRange(range);
                document.execCommand('delete', false);
                P('Đã xoá nội dung cũ (selectAll + delete)');
            }

            // 2) Chèn text bằng execCommand('insertText')
            editor.focus();
            let ok = false;
            try {
                ok = document.execCommand('insertText', false, text);
            } catch (e) {
                P(`execCommand throw: ${e.message}`);
            }

            if (ok) {
                P('execCommand insertText OK');
                fireInputEvents(editor, text);
                return;
            }
            P('execCommand insertText false');

            // 3) Thử Quill Delta API trực tiếp (nếu ql-editor)
            const quillOk = tryQuillApi(editor, text);
            if (quillOk) {
                P('Quill API insertText OK');
                fireInputEvents(editor, text);
                return;
            }

            // 4) textContent fallback (không bị TrustedHTML)
            editor.textContent = text;
            P('Dùng textContent fallback');
            fireInputEvents(editor, text);

            // 5) Thêm ClipboardEvent paste cho chắc
            try {
                const dt = new DataTransfer();
                dt.setData('text/plain', text);
                editor.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
                P('ClipboardEvent paste dispatched (thêm)');
            } catch (_) {}
        }

        function tryQuillApi(editor, text) {
            try {
                const richTextarea = editor.closest('rich-textarea');
                if (richTextarea?.__quill) {
                    richTextarea.__quill.setText(text);
                    return true;
                }
                const quill = editor.__quill || editor.parentElement?.__quill;
                if (quill) {
                    quill.setText(text);
                    return true;
                }
            } catch (e) {
                P(`tryQuillApi lỗi: ${e.message}`);
            }
            return false;
        }

        function fireInputEvents(editor, text) {
            editor.dispatchEvent(new Event('input', { bubbles: true }));
            editor.dispatchEvent(new Event('change', { bubbles: true }));
            try {
                editor.dispatchEvent(new InputEvent('input', {
                    bubbles: true,
                    inputType: 'insertText',
                    data: text,
                }));
            } catch (_) {}
        }

        // ── Chờ audio/video (blob / usercontent / tag / download) ──
        function waitForAudio(preExistingSrcs) {
            let audioCheckN = 0;
            const audioMaxMs = 90000;
            const audioCheckMs = 3000;

            const observer = new MutationObserver(() => {
                if (hasResolved) { observer.disconnect(); return; }
                checkForMediaElements();
            });
            observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });

            const audioPoller = setInterval(() => {
                audioCheckN++;
                const elapsed = audioCheckN * audioCheckMs;

                if (elapsed > audioMaxMs) {
                    clearInterval(audioPoller);
                    observer.disconnect();
                    P(`Audio không xuất hiện sau ${audioMaxMs / 1000}s`);
                    const mediaEls = document.querySelectorAll('audio, video');
                    P(`audio/video tags: ${mediaEls.length}`);
                    mediaEls.forEach((el, i) => P(`  [${i}] tag=${el.tagName} src=${(el.src || '').slice(0, 140)}`));
                    done({ success: false, error: `Audio không xuất hiện (${audioMaxMs / 1000}s)`, via: 'audio-timeout' });
                    return;
                }

                if (audioCheckN % 5 === 1) {
                    P(`media poll #${audioCheckN} (${(elapsed / 1000).toFixed(0)}s) — streamGen=${streamGenCount} batchExec=${batchExecCount}`);
                }

                checkForMediaElements();
            }, audioCheckMs);

            function checkForMediaElements() {
                if (hasResolved) return;

                // Tìm <audio> và <video> — Gemini dùng VIDEO (mp4) cho nhạc!
                const mediaEls = document.querySelectorAll('audio[src], video[src]');
                for (const el of mediaEls) {
                    if (!el.src) continue;
                    if (preExistingSrcs.has(el.src)) continue;

                    // URL contribution.usercontent.google.com/download — grab trực tiếp
                    if (el.src.includes('contribution.usercontent.google.com/download')) {
                        P(`MỚI <${el.tagName}> contribution.usercontent src=${el.src.slice(0, 140)}`);
                        clearInterval(audioPoller);
                        observer.disconnect();
                        grabBlob(el.src);
                        return;
                    }

                    // blob: hoặc data:
                    if (el.src.startsWith('blob:') || el.src.startsWith('data:')) {
                        P(`MỚI <${el.tagName}> blob/data src=${el.src.slice(0, 80)}`);
                        clearInterval(audioPoller);
                        observer.disconnect();
                        grabBlob(el.src);
                        return;
                    }
                }

                // Download links
                const dlLinks = document.querySelectorAll('a[download], a[href*="usercontent"]');
                for (const a of dlLinks) {
                    if (!a.href) continue;
                    if (a.href.includes('contribution.usercontent.google.com/download')) {
                        P(`MỚI <a> usercontent download: ${a.href.slice(0, 140)}`);
                        clearInterval(audioPoller);
                        observer.disconnect();
                        grabBlob(a.href);
                        return;
                    }
                }
            }

            function grabBlob(url) {
                if (url.startsWith('blob:') || url.startsWith('data:')) {
                    P(`grabBlob trong trang (blob/data): ${url.slice(0, 100)}`);
                    _fetch(url)
                        .then((r) => r.blob())
                        .then((blob) => {
                            P(`blob OK: type=${blob.type} size=${blob.size}`);
                            const reader = new FileReader();
                            reader.onloadend = () => done({ success: true, base64: reader.result, via: 'blob-grab' });
                            reader.onerror = () => done({ success: false, error: 'FileReader error', via: 'blob-grab' });
                            reader.readAsDataURL(blob);
                        })
                        .catch((e) => {
                            P(`grabBlob blob: lỗi: ${e.message}`);
                            done({ success: false, error: 'grabBlob: ' + e.message, via: 'blob-grab' });
                        });
                    return;
                }

                P(`grabBlob qua extension SW (https + cookie): ${url.slice(0, 140)}`);
                const id = `fb${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
                const onResult = (ev) => {
                    if (ev.detail?.id !== id) return;
                    document.removeEventListener('music-dbg-fetch-result', onResult);
                    if (hasResolved) return;
                    if (ev.detail?.ok && ev.detail?.dataUrl) {
                        P(`grabBlob SW OK (data URL length=${String(ev.detail.dataUrl).length})`);
                        done({ success: true, base64: ev.detail.dataUrl, via: 'extension-fetch-usercontent' });
                    } else {
                        const err = ev.detail?.error || 'SW fetch failed';
                        P(`grabBlob SW lỗi: ${err}`);
                        done({ success: false, error: `grabBlob: ${err}`, via: 'blob-grab' });
                    }
                };
                document.addEventListener('music-dbg-fetch-result', onResult);
                document.dispatchEvent(new CustomEvent('music-dbg-fetch', { bubbles: true, detail: { url, id } }));
                setTimeout(() => {
                    document.removeEventListener('music-dbg-fetch-result', onResult);
                    if (!hasResolved) {
                        P('grabBlob timeout 120s (bridge)');
                        done({ success: false, error: 'grabBlob: timeout bridge SW', via: 'blob-grab' });
                    }
                }, 120000);
            }
        }

        // ── Fallback: toàn bộ quá trình hết 110s ──
        setTimeout(() => {
            if (!hasResolved) {
                P('Master timeout 110s');
                done({ success: false, error: 'Master timeout (110s)', via: 'master-timeout' });
            }
        }, 110000);
    });
}
