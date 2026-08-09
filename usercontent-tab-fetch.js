/**
 * Tải contribution.usercontent.google.com trong ngữ cảnh trang Gemini (MAIN world).
 * Trình duyệt tự thêm cookie + x-browser-* headers (SW không làm được).
 */

/**
 * @param {string} targetUrl
 * @param {(s: string) => void} [onDebug]
 * @returns {Promise<{ ok: boolean, dataUrl?: string, error?: string, via?: string }>}
 */
export async function fetchUsercontentAsDataUrlInGeminiTab(targetUrl, onDebug) {
    const D = onDebug || (() => {});

    let tabs;
    try {
        tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
    } catch (e) {
        D(`tabs.query lỗi: ${e.message}`);
        return { ok: false, error: `tabs.query: ${e.message}` };
    }

    const tab = tabs.find((t) => t.active) || tabs[0];
    if (!tab?.id) {
        D('Không có tab gemini.google.com');
        return { ok: false, error: 'Không có tab Gemini mở' };
    }
    D(`Tab fetch: tabId=${tab.id}, URL=${(tab.url || '').slice(0, 80)}`);

    let execResults;
    try {
        execResults = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            world: 'MAIN',
            args: [targetUrl],
            func: async (u) => {
                try {
                    const toB64 = (buffer) => {
                        const bytes = new Uint8Array(buffer);
                        const chunk = 0x8000;
                        let binary = '';
                        for (let i = 0; i < bytes.length; i += chunk) {
                            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
                        }
                        return btoa(binary);
                    };

                    const r = await fetch(u, {
                        credentials: 'include',
                        mode: 'cors',
                        headers: { Accept: '*/*' },
                    });

                    if (!r.ok) {
                        return { ok: false, err: `HTTP ${r.status}`, status: r.status };
                    }

                    const buf = await r.arrayBuffer();
                    const ct = (r.headers.get('content-type') || '').split(';')[0].trim();

                    if (buf.byteLength < 500) {
                        return { ok: false, err: 'too-small', len: buf.byteLength };
                    }

                    const head = new Uint8Array(buf.slice(0, 128));
                    let s = 0;
                    if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) s = 3;
                    const headStr = new TextDecoder('utf-8', { fatal: false })
                        .decode(head.slice(s)).trimStart().toLowerCase();
                    if (headStr.startsWith('<!') || headStr.startsWith('<html')) {
                        return { ok: false, err: 'HTML', len: buf.byteLength, ct };
                    }

                    const x = new Uint8Array(buf);
                    const isFtyp = x[4] === 0x66 && x[5] === 0x74 && x[6] === 0x79 && x[7] === 0x70;
                    const isID3 = x[0] === 0x49 && x[1] === 0x44 && x[2] === 0x33;
                    const isMP3 = x[0] === 0xff && (x[1] & 0xe0) === 0xe0;
                    const isOgg = x[0] === 0x4f && x[1] === 0x67 && x[2] === 0x67 && x[3] === 0x53;
                    const isRIFF = x[0] === 0x52 && x[1] === 0x49 && x[2] === 0x46 && x[3] === 0x46;

                    if (!isFtyp && !isID3 && !isMP3 && !isOgg && !isRIFF) {
                        return { ok: false, err: 'not-media', len: buf.byteLength, ct, magic: Array.from(x.slice(0, 8)).map(b => b.toString(16)).join(' ') };
                    }

                    const mime = ct && !ct.includes('text') ? ct : (isFtyp ? 'video/mp4' : 'audio/mpeg');
                    const b64 = toB64(buf);
                    return { ok: true, dataUrl: `data:${mime};base64,${b64}`, len: buf.byteLength };
                } catch (e) {
                    return { ok: false, err: e.message || String(e) };
                }
            },
        });
    } catch (e) {
        D(`executeScript lỗi: ${e.message}`);
        return { ok: false, error: `executeScript: ${e.message}` };
    }

    const frameResult = execResults?.[0];
    const result = frameResult?.result;

    if (!result) {
        const errMsg = frameResult?.error?.message || 'Không có kết quả từ executeScript';
        D(`Tab fetch: ${errMsg}`);
        return { ok: false, error: errMsg };
    }

    if (result.ok && result.dataUrl) {
        D(`Tab fetch OK: ${result.len} bytes`);
        return { ok: true, dataUrl: result.dataUrl, via: 'usercontent-tab-context' };
    }

    D(`Tab fetch thất bại: ${result.err || 'unknown'}${result.ct ? ` ct=${result.ct}` : ''}${result.magic ? ` magic=${result.magic}` : ''}${result.len ? ` ${result.len}B` : ''}`);
    return { ok: false, error: result.err || 'Tab fetch failed' };
}
