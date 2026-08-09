/**
 * ImageForge — Session Manager
 * ====================================
 * Cookie rotation, session persistence, auto-refresh.
 * Ported from Gemini-API: rotate_1psidts.py + story_video_extension session logic.
 */

const STORAGE_KEY = 'musicdbg_session';
const COOKIE_CACHE_KEY = 'musicdbg_cookie_cache';
const REFRESH_ALARM = 'musicdbg_cookie_refresh';
const REFRESH_INTERVAL_MINUTES = 9; // Rotate cookies every 9 min

/**
 * Session data extracted from a logged-in Gemini tab
 */
export class GeminiSession {
    constructor(data = {}) {
        this.atValue = data.atValue || '';        // AT token (thykhd — replaces SNlM0e since March 2026)
        this.blValue = data.blValue || '';        // Build label
        this.sessionId = data.sessionId || '';    // f.sid
        this.cookies = data.cookies || {};        // Cookie dict
        this.accountPrefix = data.accountPrefix || '';
        this.extractedAt = data.extractedAt || Date.now();
    }

    isValid() {
        // AT token is optional — API works without it in streaming mode (rt=c)
        // BL value also has dynamic fallback, so session is valid if we have cookies
        return !!(this.blValue);
    }

    isExpired(maxAgeMs = 30 * 60 * 1000) { // 30 min default
        return Date.now() - this.extractedAt > maxAgeMs;
    }

    /**
     * Generate a dynamic BL fallback based on current date
     */
    static dynamicBLFallback() {
        const d = new Date();
        const dateStr = d.getFullYear().toString() +
            String(d.getMonth() + 1).padStart(2, '0') +
            String(d.getDate()).padStart(2, '0');
        return `boq_assistant-bard-web-server_${dateStr}.00_p0`;
    }
}

/**
 * Manages Gemini session lifecycle: extraction, persistence, cookie rotation
 */
export class SessionManager {
    constructor() {
        /** @type {GeminiSession|null} */
        this.session = null;
        this._refreshAlarmActive = false;
        this._alarmListenerBound = false;
    }

    /**
     * Extract session from a logged-in Gemini tab
     * @returns {Promise<GeminiSession>}
     */
    async extractSession() {
        console.log('[SessionManager] 🔐 Extracting Gemini session...');

        // 1. Find Gemini tab
        let tabs = await chrome.tabs.query({ url: 'https://gemini.google.com/*' });
        if (tabs.length === 0) {
            // Auto-open a Gemini tab
            console.log('[SessionManager] ⚠️ No Gemini tab found, opening one...');
            const newTab = await chrome.tabs.create({ url: 'https://gemini.google.com/', active: false });
            await new Promise(r => setTimeout(r, 6000)); // Wait for page load
            tabs = [newTab];
        }
        const tab = tabs[0];

        // Extract multi-account prefix from URL
        let accountPrefix = '';
        if (tab.url) {
            const prefixMatch = tab.url.match(/gemini\.google\.com(\/u\/\d+)/);
            if (prefixMatch) {
                accountPrefix = prefixMatch[1];
                console.log(`[SessionManager] 👤 Multi-account prefix: ${accountPrefix}`);
            }
        }

        // 2. Extract cookies using getAll (matches reference)
        const cookies = await this._extractCookies();

        // 3. Extract AT token + build label via chrome.scripting
        // The extraction function used in both MAIN and fallback contexts
        const extractionFunc = () => {
            try {
                const html = document.documentElement.outerHTML.substring(0, 300000);

                // === AT token (XSRF) ===
                let atValue = '';
                // Priority 1: SNlM0e
                const atMatch = html.match(/"SNlM0e":"([^"]+)"/);
                if (atMatch) atValue = atMatch[1];
                // Priority 2: WIZ_global_data
                if (!atValue) {
                    try { atValue = window.WIZ_global_data?.SNlM0e || ''; } catch (e) {}
                }
                // Priority 3: thykhd
                if (!atValue) {
                    const thyMatch = html.match(/"thykhd":"([^"]+)"/);
                    if (thyMatch) atValue = thyMatch[1];
                }
                // Priority 4: DyAJAc
                if (!atValue) {
                    const dyMatch = html.match(/"DyAJAc":"([^"]+)"/);
                    if (dyMatch) atValue = dyMatch[1];
                }

                // === Session ID (f.sid) ===
                let sessionId = '';
                const sidMatch = html.match(/"FdrFJe":"(-?\d+)"/);
                if (sidMatch) sessionId = sidMatch[1];
                else {
                    try { sessionId = window.WIZ_global_data?.FdrFJe || String(Date.now()); } catch (e) { sessionId = String(Date.now()); }
                }

                // === Build label (BL) — most critical ===
                let blValue = '';
                // Pattern 1: cfb2h key
                const blMatch = html.match(/"cfb2h":"([^"]+)"/);
                if (blMatch) blValue = blMatch[1];
                // Pattern 2: WIZ_global_data
                if (!blValue) {
                    try { blValue = window.WIZ_global_data?.cfb2h || ''; } catch (e) {}
                }
                // Pattern 3: boq_assistant-bard-web-server pattern anywhere in HTML
                if (!blValue) {
                    const boqMatch = html.match(/(boq_assistant-bard-web-server_\d{8}\.\d+_p\d+)/);
                    if (boqMatch) blValue = boqMatch[1];
                }
                // Pattern 4: Any boq_ build label
                if (!blValue) {
                    const anyBoqMatch = html.match(/(boq_[a-zA-Z0-9_-]+_\d{8}\.\d+_p\d+)/);
                    if (anyBoqMatch) blValue = anyBoqMatch[1];
                }

                return { atValue, blValue, sessionId };
            } catch (e) {
                return { atValue: '', blValue: '', sessionId: String(Date.now()) };
            }
        };

        let results = null;

        // Attempt 1: MAIN world (can access window.WIZ_global_data)
        try {
            results = await chrome.scripting.executeScript({
                target: { tabId: tab.id },
                func: extractionFunc,
                world: 'MAIN'
            });
        } catch (e1) {
            console.warn('[SessionManager] ⚠️ MAIN world extraction failed:', e1.message);

            // Attempt 2: Default world (ISOLATED — no window access but can read DOM)
            try {
                results = await chrome.scripting.executeScript({
                    target: { tabId: tab.id },
                    func: extractionFunc
                });
            } catch (e2) {
                console.warn('[SessionManager] ⚠️ ISOLATED world extraction failed:', e2.message);

                // Attempt 3: Reload tab and retry
                if (e1.message?.includes('Cannot access') || e1.message?.includes('permission') ||
                    e2.message?.includes('Cannot access') || e2.message?.includes('permission')) {
                    console.log('[SessionManager] 🔄 Reloading Gemini tab and retrying...');
                    await chrome.tabs.reload(tab.id);
                    await new Promise(r => setTimeout(r, 6000));
                    try {
                        results = await chrome.scripting.executeScript({
                            target: { tabId: tab.id },
                            func: extractionFunc,
                            world: 'MAIN'
                        });
                    } catch (e3) {
                        console.error('[SessionManager] ❌ All extraction attempts failed');
                    }
                }
            }
        }

        const extracted = results?.[0]?.result || {};

        // Dynamic BL fallback if extraction didn't get it
        if (!extracted.blValue) {
            extracted.blValue = GeminiSession.dynamicBLFallback();
            console.warn(`[SessionManager] ⚠️ BL not found in page, using dynamic fallback: ${extracted.blValue}`);
        }

        if (!extracted.atValue) {
            console.warn('[SessionManager] ⚠️ AT token not found (OK — not required for streaming mode)');
        }

        this.session = new GeminiSession({
            ...extracted,
            accountPrefix,
            cookies,
            extractedAt: Date.now()
        });

        // Debug: log what we extracted
        console.log('[SessionManager] 📊 Session details:', {
            atToken: this.session.atValue ? `${this.session.atValue.substring(0, 20)}... (${this.session.atValue.length} chars)` : 'MISSING',
            blValue: this.session.blValue || 'MISSING',
            sessionId: this.session.sessionId || 'MISSING',
            accountPrefix: this.session.accountPrefix || '(none)',
            cookieCount: Object.keys(this.session.cookies).length,
            cookieNames: Object.keys(this.session.cookies).slice(0, 10).join(', ')
        });

        // Save to storage
        await this._saveSession();

        // Start cookie rotation
        await this._startCookieRotation();

        console.log('[SessionManager] ✅ Session extracted successfully');
        return this.session;
    }

    /**
     * Get current session, extract if needed
     * @returns {Promise<GeminiSession>}
     */
    async getSession() {
        console.log('[SessionManager] 🔍 getSession called, has session:', !!this.session, 'valid:', this.session?.isValid(), 'expired:', this.session?.isExpired());

        if (this.session?.isValid() && !this.session.isExpired()) {
            console.log('[SessionManager] ✅ Using cached session');
            return this.session;
        }

        // Try loading from storage
        const loaded = await this._loadSession();
        if (loaded?.isValid() && !loaded.isExpired()) {
            this.session = loaded;
            console.log('[SessionManager] ✅ Loaded session from storage');
            return this.session;
        }

        // Need fresh extraction
        console.log('[SessionManager] 🔄 Need fresh extraction...');
        return await this.extractSession();
    }

    /**
     * Invalidate current session (forces re-extraction)
     */
    invalidate() {
        this.session = null;
        console.log('[SessionManager] 🔄 Session invalidated');
    }

    /**
     * Build request headers (basic, no model-specific)
     * @param {object} modelConfig - Model headers from models.js
     * @returns {Promise<object>}
     */
    async buildHeaders(modelConfig = {}) {
        const session = await this.getSession();
        const sapisidHash = await this.buildSapisidHash();

        return {
            'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8',
            'Origin': 'https://gemini.google.com',
            'Referer': 'https://gemini.google.com/',
            'X-Same-Domain': '1',
            ...(sapisidHash ? { 'Authorization': `SAPISIDHASH ${sapisidHash}` } : {}),
            ...modelConfig
        };
    }

    /**
     * Build SAPISIDHASH for authorization
     * @returns {Promise<string|null>}
     */
    async buildSapisidHash() {
        const session = await this.getSession();
        const sapisid = session.cookies['SAPISID'] || session.cookies['__Secure-1PAPISID'];
        return await this._generateSapisidHash(sapisid);
    }

    /**
     * Build Cookie header string from stored cookies
     * @returns {string}
     */
    buildCookieHeader() {
        if (!this.session?.cookies) return '';
        return Object.entries(this.session.cookies)
            .map(([k, v]) => `${k}=${v}`)
            .join('; ');
    }

    // ==================== Private Methods ====================

    async _extractCookies() {
        // Fix #15: Filter to only Gemini-relevant cookies (auth + session)
        // instead of extracting ALL .google.com cookies (YouTube, Gmail, etc.)
        const RELEVANT_COOKIE_NAMES = new Set([
            'SAPISID', '__Secure-1PAPISID', '__Secure-3PAPISID',
            'SID', '__Secure-1PSID', '__Secure-3PSID',
            'SSID', '__Secure-1PSIDTS', '__Secure-3PSIDTS',
            'HSID', 'APISID', 'NID', '__Secure-1PSIDCC', '__Secure-3PSIDCC',
            '1P_JAR', 'SIDCC'
        ]);

        try {
            const cookies = await chrome.cookies.getAll({ domain: '.google.com' });
            const cookieMap = {};
            cookies.forEach(c => {
                if (RELEVANT_COOKIE_NAMES.has(c.name)) {
                    cookieMap[c.name] = c.value;
                }
            });
            console.log(`[SessionManager] 🍪 Extracted ${Object.keys(cookieMap).length} relevant cookies (from ${cookies.length} total)`);
            return cookieMap;
        } catch (e) {
            console.warn('[SessionManager] Cookie extraction failed:', e.message);
            return {};
        }
    }

    async _generateSapisidHash(sapisid) {
        if (!sapisid) return null;

        const timestamp = Math.floor(Date.now() / 1000);
        const input = `${timestamp} ${sapisid} https://gemini.google.com`;

        const encoder = new TextEncoder();
        const data = encoder.encode(input);
        const hashBuffer = await crypto.subtle.digest('SHA-1', data);
        const hashArray = Array.from(new Uint8Array(hashBuffer));
        const hashHex = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

        return `${timestamp}_${hashHex}`;
    }

    async _saveSession() {
        if (!this.session) return;
        await chrome.storage.local.set({
            [STORAGE_KEY]: {
                atValue: this.session.atValue,
                blValue: this.session.blValue,
                sessionId: this.session.sessionId,
                cookies: this.session.cookies,
                accountPrefix: this.session.accountPrefix,
                extractedAt: this.session.extractedAt
            }
        });
    }

    async _loadSession() {
        try {
            const result = await chrome.storage.local.get(STORAGE_KEY);
            if (result[STORAGE_KEY]) {
                return new GeminiSession(result[STORAGE_KEY]);
            }
        } catch (e) {
            console.warn('[SessionManager] Failed to load session:', e);
        }
        return null;
    }

    async _startCookieRotation() {
        if (this._refreshAlarmActive) return;

        await chrome.alarms.create(REFRESH_ALARM, {
            periodInMinutes: REFRESH_INTERVAL_MINUTES
        });
        this._refreshAlarmActive = true;

        // Only bind listener once
        if (!this._alarmListenerBound) {
            this._alarmListenerBound = true;
            chrome.alarms.onAlarm.addListener(async (alarm) => {
                if (alarm.name === REFRESH_ALARM) {
                    await this._rotateCookies();
                }
            });
        }

        console.log(`[SessionManager] ⏰ Cookie rotation started (every ${REFRESH_INTERVAL_MINUTES}min)`);
    }

    async _rotateCookies() {
        try {
            // Check cache to avoid 429
            const cache = await chrome.storage.local.get(COOKIE_CACHE_KEY);
            const lastRotation = cache[COOKIE_CACHE_KEY]?.timestamp || 0;
            if (Date.now() - lastRotation < 60000) {
                console.log('[SessionManager] Cookie rotation skipped (too recent)');
                return;
            }

            // Call Google's RotateCookies endpoint
            const response = await fetch('https://accounts.google.com/RotateCookies', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: '[000,"-0000000000000000000"]',
                credentials: 'include'
            });

            if (response.ok) {
                // Re-extract cookies after rotation
                const cookies = await this._extractCookies();
                if (this.session) {
                    this.session.cookies = cookies;
                    this.session.extractedAt = Date.now();
                    await this._saveSession();
                }

                await chrome.storage.local.set({
                    [COOKIE_CACHE_KEY]: { timestamp: Date.now() }
                });

                console.log('[SessionManager] 🔄 Cookies rotated successfully');
            } else if (response.status === 401) {
                console.warn('[SessionManager] ⚠️ Cookie rotation failed: 401 Unauthorized');
                this.invalidate();
            }
        } catch (error) {
            console.warn('[SessionManager] Cookie rotation error:', error.message);
        }
    }

    /**
     * Cleanup: stop alarms
     */
    async close() {
        await chrome.alarms.clear(REFRESH_ALARM);
        this._refreshAlarmActive = false;
    }
}

// Singleton instance
export const sessionManager = new SessionManager();
