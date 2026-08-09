# Tài liệu Music Gen Debug (API-only)

Extension tạo nhạc qua **StreamGenerate** + **batchexecute** (Gemini Web), không thao tác DOM tab.

## Mục lục

| Tài liệu | Nội dung |
|----------|----------|
| [data-url.md](./data-url.md) | Data URL được tạo ra **như thế nào** (từ URL contribution → base64 trong service worker). |
| [file-audio-cuoi-cung.md](./file-audio-cuoi-cung.md) | **File audio sau cùng** trong UI là gì, khác gì file `.mp3` trên đĩa, và hướng mở rộng lưu file. |

## Luồng tóm tắt

1. Side panel → `background.js` → `generateMusicViaAPI()` (`music-audio-stream.js`).
2. Lấy link `contribution.usercontent.google.com/download?...` từ StreamGenerate và/hoặc poll.
3. `fetch` nhị phân trong **service worker** (hoặc fallback tab Gemini) → **`data:<mime>;base64,...`**.
4. Trả về side panel → gán vào `<audio src="...">`.

Chi tiết từng bước nằm trong hai file trên.
