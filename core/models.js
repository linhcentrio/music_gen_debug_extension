/**
 * Gemini Web Agent — Models Configuration
 * ========================================
 * Multi-provider model catalog.
 * Providers: gemini-web (reverse-engineered), openai (Codex/GPT), gemini-api (official)
 */

// ============================================================================
// GEMINI WEB MODELS (reverse-engineered, default provider)
// ============================================================================

export const MODELS = {
    PRO: {
        name: 'gemini-3.1-pro',
        provider: 'gemini-web',
        headers: {},
        description: 'Gemini 3.1 Pro — chất lượng cao, suy luận sâu'
    },
    FLASH: {
        name: 'gemini-3.0-flash',
        provider: 'gemini-web',
        headers: {},
        description: 'Gemini 3.0 Flash — nhanh, tiết kiệm, mặc định'
    },
    FLASH_THINKING: {
        name: 'gemini-3.0-flash-thinking',
        provider: 'gemini-web',
        headers: {},
        description: 'Gemini 3.0 Flash Thinking — suy luận từng bước'
    }
};

export const DEFAULT_MODEL = MODELS.FLASH;

// ============================================================================
// MULTI-PROVIDER MODEL CATALOG
// ============================================================================

export const ALL_MODELS = {
    // Gemini Web (reverse-engineered) — default, no API key needed
    'gemini-web': [
        { name: 'gemini-3.1-pro', description: 'Gemini 3.1 Pro — suy luận sâu' },
        { name: 'gemini-3.0-flash', description: 'Gemini 3.0 Flash — nhanh, mặc định' },
        { name: 'gemini-3.0-flash-thinking', description: 'Gemini 3.0 Flash Thinking — từng bước' },
    ],
    // OpenAI — via Codex OAuth or API key
    'openai': [
        { name: 'gpt-5.4', description: 'GPT-5.4 — latest, most capable' },
        { name: 'gpt-5.3-codex', description: 'GPT-5.3 Codex — latest coding' },
        { name: 'gpt-5.2-codex', description: 'GPT-5.2 Codex — strong coding' },
        { name: 'gpt-5.1-codex-max', description: 'GPT-5.1 Codex Max — max capability' },
        { name: 'gpt-5.1-codex', description: 'GPT-5.1 Codex — balanced' },
        { name: 'gpt-5-codex', description: 'GPT-5 Codex — stable' },
        { name: 'gpt-4o', description: 'GPT-4o — multimodal' },
        { name: 'gpt-5-codex-mini', description: 'GPT-5 Codex Mini — economy' },
        { name: 'gpt-5.2', description: 'GPT-5.2 — general purpose' },
        { name: 'gpt-5.1', description: 'GPT-5.1 — general purpose' },
    ],
    // Gemini API (official) — via API key
    'gemini-api': [
        { name: 'gemini-2.5-pro', description: 'Gemini 2.5 Pro — reasoning, coding' },
        { name: 'gemini-2.0-flash', description: 'Gemini 2.0 Flash — fast, balanced' },
        { name: 'gemini-2.0-flash-lite', description: 'Gemini 2.0 Flash Lite — economy' },
        { name: 'gemini-1.5-pro', description: 'Gemini 1.5 Pro — 1M context' },
        { name: 'gemini-1.5-flash', description: 'Gemini 1.5 Flash — legacy' },
    ],
    // Gemini CLI (OAuth) — via cloudcode-pa.googleapis.com
    'gemini-cli': [
        { name: 'gemini-3-flash', description: 'Gemini 3 Flash — fast, via CLI OAuth' },
        { name: 'gemini-3-pro', description: 'Gemini 3 Pro — powerful, via CLI OAuth' },
        { name: 'gemini-2.5-pro', description: 'Gemini 2.5 Pro — reasoning' },
        { name: 'gemini-2.5-flash', description: 'Gemini 2.5 Flash — balanced' },
    ],
};

/**
 * Get all providers with their model lists.
 * @returns {Object} { providerName: [{name, description}] }
 */
export function getAllModels() {
    return ALL_MODELS;
}

/**
 * Lấy model theo tên (backward compatible — gemini-web only)
 * @param {string} name
 * @returns {object|null}
 */
export function getModelByName(name) {
    const normalized = name.toLowerCase().trim();
    for (const model of Object.values(MODELS)) {
        if (model.name === normalized) return model;
    }
    // Legacy mappings
    const legacy = { 'gemini-3.0-pro': MODELS.PRO, 'pro': MODELS.PRO, 'flash': MODELS.FLASH, 'thinking': MODELS.FLASH_THINKING };
    return legacy[normalized] || null;
}

/**
 * Find model info across all providers.
 * @param {string} modelName
 * @returns {{provider: string, name: string, description: string}|null}
 */
export function findModelAcrossProviders(modelName) {
    const normalized = modelName.toLowerCase().trim();
    for (const [provider, models] of Object.entries(ALL_MODELS)) {
        for (const m of models) {
            if (m.name.toLowerCase() === normalized) {
                return { provider, ...m };
            }
        }
    }
    return null;
}
