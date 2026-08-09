/**
 * Sinh ý tưởng / prompt ngẫu nhiên cho chat tạo nhạc Gemini Web (giống tin nhắn trong payload).
 */

const MOODS = [
    'vui vẻ, năng động',
    'lo-fi chill buổi tối',
    'epic cinematic',
    'acoustic ấm áp',
    'synth-pop tươi sáng',
    'jazz nhẹ nhàng',
    'rock indie',
    'ambient mơ màng',
];

const SUBJECTS = [
    'một chú mèo cam chạy trên mái nhà',
    'bình minh trên biển',
    'xe đạp trong phố nhỏ',
    'cốc cà phê và mưa nhẹ',
    'khoảnh khắc chia tay ga tàu',
    'đêm thành phố và đèn neon',
    'khu vườn đầy hoa sau cơn mưa',
    'bạn thân cười đùa dưới nắng',
];

const INSTR = [
    'guitar acoustic, vỗ tay nhẹ',
    'piano và string pad',
    'synth lead và bass điện',
    'drum acoustic và bass upright',
    'ukulele và whistle',
];

/**
 * @returns {string} Một đoạn mô tả tiếng Việt để (tuỳ chọn) đưa vào pipeline tạo prompt Anh
 */
export function randomMusicIdeaVi() {
    const mood = MOODS[Math.floor(Math.random() * MOODS.length)];
    const sub = SUBJECTS[Math.floor(Math.random() * SUBJECTS.length)];
    const ins = INSTR[Math.floor(Math.random() * INSTR.length)];
    return `Hãy tạo một đoạn nhạc ${mood}, lấy cảm hứng từ hình ảnh: ${sub}. Gợi ý nhạc cụ: ${ins}. Nhịp vừa phải, dễ nghe.`;
}

/**
 * Prompt tiếng Anh ngắn, sẵn sàng dán vào ô chat (không cần gọi API sinh prompt).
 */
export function randomMusicPromptEn() {
    const mood = ['upbeat', 'chill', 'cinematic', 'warm acoustic', 'bright synth-pop', 'late-night lo-fi', 'indie rock'][
        Math.floor(Math.random() * 7)
    ];
    const sub = [
        'orange cats on a rooftop',
        'sunrise over the ocean',
        'rain on a café window',
        'friends laughing in the park',
        'a night train leaving the station',
        'neon city streets after rain',
    ][Math.floor(Math.random() * 6)];
    const ins = ['acoustic guitar and light claps', 'piano and soft strings', 'synth pads and punchy drums'][
        Math.floor(Math.random() * 3)
    ];
    return `Create a short ${mood} music piece inspired by: ${sub}. Use ${ins}. Keep it catchy and radio-friendly.`;
}
