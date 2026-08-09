/**
 * Template Music Gen — khớp capture (new_payload.txt, music-gen-payload.txt).
 * StreamGenerate: inner[0][0] = mô tả người dùng; inner[0][9][6][3,4] = templateId + thẻ preset + ảnh/mp3 mẫu 30s.
 * Độ dài file render vẫn do server quyết; cấu trúc này = đúng luồng web khi chọn thể loại + ô mô tả.
 */
export const MUSIC_GEN_TEMPLATES = {
    /** new_payload.txt — Lo-fi / ambient / forest bath */
    forest_lofi: {
        templateId: 'AtyAtQ8jwjm5GKb',
        cardTitle: 'Hoà mình vào thiên nhiên',
        imageUrl:
            'https://www.gstatic.com/bard-robin-zs/musicgen/image_assets/webp/forest_bath_v3.webp',
        previewMp3Url:
            'https://www.gstatic.com/bard-robin-zs/musicgen/audio_assets/30s/forest_bath.mp3',
    },
    /** music-gen-payload — Latin Pop */
    latin_pop: {
        templateId: '7GRty74JGzGRHRA',
        cardTitle: 'Nhạc Latin Pop',
        imageUrl:
            'https://www.gstatic.com/bard-robin-zs/musicgen/image_assets/webp/latin_pop_v2.webp',
        previewMp3Url:
            'https://www.gstatic.com/bard-robin-zs/musicgen/audio_assets/30s/latin_pop.mp3',
    },
    /** music-gen-payload — Rap / boom bap */
    boom_bap_rap: {
        templateId: '7SAXCf75CToiwWi',
        cardTitle: 'Nhạc Rap thập niên 90',
        imageUrl:
            'https://www.gstatic.com/bard-robin-zs/musicgen/image_assets/webp/boom_bap_v2.webp',
        previewMp3Url:
            'https://www.gstatic.com/bard-robin-zs/musicgen/audio_assets/30s/90_s_rap.mp3',
    },
};

const GENRE_TO_TEMPLATE_KEY = {
    auto: 'forest_lofi',
    lofi: 'forest_lofi',
    ambient: 'forest_lofi',
    instrumental: 'forest_lofi',
    epic_cinematic: 'forest_lofi',
    classical: 'forest_lofi',
    jazz: 'forest_lofi',
    rock: 'boom_bap_rap',
    hiphop: 'boom_bap_rap',
    pop: 'latin_pop',
    folk_acoustic: 'forest_lofi',
    electronic: 'forest_lofi',
};

/**
 * @param {string} [genreId] — id từ music-genre-presets (auto, lofi, …)
 * @returns {typeof MUSIC_GEN_TEMPLATES.forest_lofi}
 */
export function getMusicGenTemplateForGenre(genreId) {
    const key = GENRE_TO_TEMPLATE_KEY[genreId] || GENRE_TO_TEMPLATE_KEY.auto;
    return MUSIC_GEN_TEMPLATES[key] || MUSIC_GEN_TEMPLATES.forest_lofi;
}
