/**
 * Preset thể loại — gợi ý cho bước sinh prompt (Gemini Web StreamGenerate).
 * Độ dài thực tế do backend Music Gen quyết định; prompt hướng tới track dài (~3–4+ phút).
 */
export const MUSIC_GENRE_PRESETS = [
    {
        id: 'auto',
        label: 'Tự động (theo ý tưởng)',
        hintVi:
            'Phân tích ý tưởng và chọn thể loại + mood phù hợp nhất; ưu tiên bài dài, có cấu trúc rõ.',
    },
    {
        id: 'epic_cinematic',
        label: 'Epic / Cinematic',
        hintVi:
            'Orchestra, trống lớn, pad không gian, arc cảm xúc rõ (mở — leo dần — cao trào — hạ).',
    },
    {
        id: 'instrumental',
        label: 'Không lời (Instrumental)',
        hintVi:
            'Chỉ nhạc cụ, không lời hát. Mô tả layers (strings, piano, guitar, ambient). Cấu trúc A–B–A hoặc tương tự, đủ biến tấu cho track dài.',
    },
    {
        id: 'classical',
        label: 'Cổ điển / Neo-classical',
        hintVi:
            'Piano solo, quartet dây, hoặc orchestral nhẹ; rõ chủ đề — phát triển — tái hiện; tránh EDM.',
    },
    {
        id: 'lofi',
        label: 'Lo-fi / Chill',
        /** Preset mặc định = nhạc nền không lời (không vocal). */
        instrumentalOnly: true,
        hintVi:
            '**Chỉ nhạc cụ / sample — không lời hát, không vocal, không rap, không spoken word.** Boom bap nhẹ, vinyl crackle, bass ấm, hat mềm; lặp có biến thể nhỏ. Trong musicPrompt bắt buộc nhắc: instrumental only / không lời.',
    },
    {
        id: 'jazz',
        label: 'Jazz / Swing nhẹ',
        hintVi:
            'Walking bass, piano voicing, brush drums; có chỗ cho solo ngắn (giả lập improv trong mô tả).',
    },
    {
        id: 'rock',
        label: 'Rock / Indie rock',
        hintVi:
            'Guitar điện, live drums, dynamic verse/chorus; energy vừa đến cao.',
    },
    {
        id: 'hiphop',
        label: 'Hip-hop / Rap',
        hintVi:
            '808, hi-hat pattern, bounce; nếu có lời: nhiều verse + hook lặp, flow rõ.',
    },
    {
        id: 'pop',
        label: 'Pop',
        hintVi:
            'Verse–pre-chorus–chorus rõ; hook dễ nhớ; sản xuất hiện đại.',
    },
    {
        id: 'folk_acoustic',
        label: 'Folk / Acoustic',
        hintVi:
            'Guitar acoustic, whistle/ukulele nếu phù hợp; kể chuyện, không gian ấm.',
    },
    {
        id: 'ambient',
        label: 'Ambient / Drone',
        instrumentalOnly: true,
        hintVi:
            '**Không vocal.** Pads dài, texture thay đổi chậm; ít nhịp mạnh; instrumental only.',
    },
    {
        id: 'electronic',
        label: 'Electronic / Synthwave',
        hintVi:
            'Synth arpeggio, sidechain, kick; không gian retro hoặc future.',
    },
];

export function getGenrePresetById(id) {
    return MUSIC_GENRE_PRESETS.find((g) => g.id === id) || MUSIC_GENRE_PRESETS[0];
}
