/**
 * Sinh nội dung chat để tạo nhạc trên Gemini Web (app tiếng Việt),
 * KHÔNG dùng MusicFX / Google AI Labs — cùng mục tiêu với bản reverse gemini-web-music-export
 * (StreamGenerate → thẻ nhạc, tùy chọn Longer/Shorter/… qua Te6DCf — phần đó debug riêng).
 *
 * Prompt được tối ưu qua **cùng phiên Gemini Web** (StreamGenerate trong extension), không cần CDP.
 */
import { geminiEngine } from './core/gemini-engine.js';
import { getGenrePresetById } from './music-genre-presets.js';

const GEMINI_APP_VI = 'https://gemini.google.com/app?hl=vi';

/**
 * Hướng dẫn model: prompt để gửi API Music Gen — nhấn mạnh độ dài (~3–4+ phút), cấu trúc, lời đủ dài khi có vocal.
 * Tham số độ dài chèn động qua buildPromptSystem().
 */
function buildPromptSystem(targetDurationSec, genreHintVi, instrumentalOnly) {
    const min = Math.max(120, Math.round(targetDurationSec / 60));
    const instrBlock = instrumentalOnly
        ? `
CHẾ ĐỘ **NHẠC KHÔNG LỜI (instrumental)** — BẮT BUỘC:
- **Không** giọng hát, **không** rap, **không** spoken word, **không** “vocal hook” có lời.
- Trong **musicPrompt** phải có ít nhất một cụm rõ ràng kiểu: **instrumental only**, **no vocals**, **không lời** (có thể song ngữ).
- Trường **"genre"** phải khớp preset user (vd. Lo-fi / Chill, Ambient) — **không** đổi sang synth-pop / pop **có vocal** hay mô tả bài hát có ca sĩ.
- **Cấu trúc** dùng từ kiểu: section A/B, intro/outro, layers nhạc cụ — **không** mô tả “verse/chorus có lời” trừ khi chỉ là analogy cho giai điệu nhạc cụ.
- Trường **"lyrics"**: chỉ là **kịch bản cấu trúc / timeline nhạc cụ** (intro bao nhiêu bar, khi nào thêm hat…), **không** viết lời bài hát.`
        : '';
    const lyricsRule = instrumentalOnly
        ? `3. Trường "lyrics" chỉ là **timeline / cấu trúc nhạc cụ** (không lời hát). musicPrompt nhất quán với điều đó.`
        : `3. Nếu **không lời / instrumental**: trường "lyrics" ghi **kịch bản cấu trúc nhạc** (A–B–A, layers…), không cần lời hát.
4. Nếu **có lời**: field "lyrics" và "musicPrompt" phải **nhất quán** — hook/verse trong lyrics được phản ánh trong musicPrompt.`;

    return `Bạn là trợ lý soạn **một prompt duy nhất** cho tính năng tạo nhạc trong **Google Gemini Web** (${GEMINI_APP_VI}).

BỐI CẢNH:
- User dùng **Music Gen trong chat Gemini** (ứng dụng web), không phải MusicFX hay AI Labs riêng.
- Prompt của bạn sẽ được gửi qua API để sinh file nhạc (mp3/mp4). Không nhắc MusicFX, DJ booth.

ĐỘ DÀI & CẤU TRÚC (quan trọng):
- Mục tiêu thời lượng: **khoảng ${targetDurationSec} giây** (≈ ${min}+ phút). Hệ thống có thể không khớp từng giây; bạn phải **yêu cầu rõ** bài **dài, đầy đủ phần** để tối đa hóa độ dài.
- Trong musicPrompt bắt buộc có các ý: (1) thể loại & mood & nhạc cụ chính; (2) **cấu trúc** — ví dụ intro → section → bridge → outro (hoặc tương đương); (3) nhắc **track dài / full-length / extended**, tránh “đoạn ngắn 30 giây”.
${instrumentalOnly ? '- **Không** gợi ý bài hát có ca sĩ / vocal melody có lời.' : '- Nếu thể loại **có lời**: lyrics phải là **bản thảo đủ dài** (nhiều khổ: verse A, chorus, verse B, bridge…) để khi hát/rap có thể kéo dài; tránh chỉ 4 dòng.'}

THỂ LOẠI (user đã chọn hoặc “tự động”):
${genreHintVi}
${instrBlock}

QUY TẮC:
1. Caption ảnh / ý tưởng: bám sát chủ thể và cảm xúc.
2. musicPrompt: **tiếng Việt hoặc Anh**, 1 khối văn mạch lạc (có thể nhiều đoạn trong một chuỗi), sẵn sàng gửi thẳng — không markdown.
${lyricsRule}

FORMAT OUTPUT — đúng 1 JSON object (không markdown fence):
{
  "genre": "nhãn thể loại ngắn (Anh hoặc Việt) — khớp preset user",
  "musicPrompt": "toàn bộ prompt gửi đi để tạo nhạc — có yêu cầu độ dài ~${targetDurationSec}s và cấu trúc đầy đủ",
  "lyrics": "${instrumentalOnly ? 'timeline/cấu trúc nhạc cụ (không lời)' : 'lời bài đủ khổ HOẶC (nếu instrumental) mô tả cấu trúc & diễn biến thay cho lời'}"
}`;
}

async function sendToGeminiWeb(prompt, systemPrompt, onLine) {
    await geminiEngine.init();
    geminiEngine.startChat();
    if (onLine) onLine('geminiEngine.init OK');
    const fullPrompt = systemPrompt ? `${systemPrompt}\n\n---\n\n${prompt}` : prompt;
    if (onLine) onLine(`sendPrompt: userPromptLength=${prompt.length}, fullLength=${fullPrompt.length}`);
    const result = await geminiEngine.sendPrompt(fullPrompt);
    const text = result?.text || '';
    if (onLine) onLine(`sendPrompt xong: responseLength=${text.length}`);
    return text;
}

/**
 * @param {{
 *   userIdea?: string,
 *   captions?: Array<{text?: string, category?: string}>,
 *   knowledgeContext?: string,
 *   genreId?: string,
 *   targetDurationSec?: number,
 *   onProgress?: Function
 * }} options
 * @returns {Promise<object & { debugLogs?: string[] }>}
 */
export async function generateMusicPrompt(options) {
    const {
        userIdea = '',
        captions = [],
        knowledgeContext = '',
        genreId = 'auto',
        targetDurationSec: rawDur = 240,
        onProgress = null,
    } = options;

    const targetDurationSec = Math.min(600, Math.max(120, Number(rawDur) || 240));
    const preset = getGenrePresetById(genreId);
    const genreBlock =
        preset.id === 'auto'
            ? '- User chọn **tự động**: bạn tự suy ra thể loại tối ưu từ ý tưởng.'
            : `- Preset: **${preset.label}**.\n- Gợi ý kỹ thuật: ${preset.hintVi}`;
    const instrumentalOnly = Boolean(preset.instrumentalOnly);
    const systemPrompt = buildPromptSystem(targetDurationSec, genreBlock, instrumentalOnly);

    const debugLogs = [];
    const ts = () => new Date().toISOString();
    const D = (msg) => {
        const line = `[${ts()}] ${msg}`;
        debugLogs.push(line);
        if (onProgress) onProgress('debug', msg);
        console.log('[MusicDbg prompt]', msg);
    };

    D(`Mục tiêu: prompt cho chat Gemini Web (${GEMINI_APP_VI}), không MusicFX`);

    const contextParts = [];

    if (captions.length > 0) {
        const captionText = captions
            .map((c, i) => `[Ảnh ${i + 1} - ${c.category || 'SUBJECT'}]: ${c.text}`)
            .join('\n');
        contextParts.push(`[PHÂN TÍCH ẢNH]\n${captionText}`);
    }

    if (userIdea) contextParts.push(`[Ý TƯỞNG USER]\n${userIdea}`);
    if (knowledgeContext) contextParts.push(`[NGỮ CẢNH THÊM]\n${knowledgeContext}`);

    const context = contextParts.length > 0 ? '\n---\nCONTEXT:\n' + contextParts.join('\n\n') : '';

    const prompt = `Dựa ngữ cảnh dưới đây, soạn nội dung để tạo nhạc trong **Gemini Web** (hl=vi).
Mục tiêu độ dài track: **~${targetDurationSec} giây** (ưu tiên bài dài, nhiều phần).
Thể loại preset: **${preset.label}** (id=${preset.id}).
${context}

Trả về đúng một JSON object theo format hệ thống.`;

    D('Gọi StreamGenerate (gemini-engine) để sinh JSON (tối ưu độ dài + thể loại)…');

    const response = await sendToGeminiWeb(prompt, systemPrompt, (msg) => D(msg));

    try {
        const jsonMatch = response.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
            const parsed = JSON.parse(jsonMatch[0]);
            D('Parse JSON OK');
            if (instrumentalOnly && typeof parsed.musicPrompt === 'string') {
                let mp = parsed.musicPrompt.trim();
                if (!/instrumental\s*only|không\s*lời|no\s*vocals?|no\s*singing/i.test(mp)) {
                    mp = `Instrumental only — no vocals, no singing, no speech. ${mp}`;
                }
                parsed.musicPrompt = mp;
            }
            return {
                ...parsed,
                targetDurationSec,
                genreId: preset.id,
                genreLabel: preset.label,
                instrumentalOnly,
                debugLogs,
            };
        }
    } catch (e) {
        D(`Parse JSON lỗi: ${e.message}`);
    }

    return {
        genre: 'Unknown',
        musicPrompt: userIdea || 'Tạo một đoạn nhạc vui tươi trên Gemini',
        lyrics: response.replace(/```json|```/g, '').trim(),
        targetDurationSec,
        genreId: preset.id,
        genreLabel: preset.label,
        instrumentalOnly,
        debugLogs,
    };
}
