# File audio sau cùng là gì?

Có hai khái niệm dễ lẫn:

1. **Trong extension (preview)** — cái user nghe được ngay sau khi bấm *Tạo nhạc (API)*.  
2. **File trên đĩa** (`.mp3` / `.wav` trong thư mục Downloads) — extension **chưa** tự tạo sẵn; cần thêm bước hoặc tính năng tải xuống.

---

## 1. “File audio sau cùng” trong extension = gì?

Sau khi `generateMusicViaAPI()` thành công:

- **background.js** trả về `result.base64` (một **data URL**).
- **sidepanel.js** gọi **`setAudioDataUrl(player, result.base64)`**:
  - `pause()`, xóa `src`, `load()`, gán `src = dataUrl`, `load()` lại  
  → trình duyệt decode và phát qua phần tử **`<audio id="player">`**.

Vậy “file sau cùng” ở đây là **một nguồn phát trong bộ nhớ**: không có đường dẫn `C:\...` trừ khi bạn tự xuất.

**Độ dài thực** (giây) extension log từ `player.duration` sau sự kiện `loadedmetadata` — phản ánh đúng media đang gán cho `<audio>`, không phải mục tiêu prompt.

---

## 2. Quan hệ với URL server (contribution)

Thứ tự logic:

1. Server Gemini trả **link HTTPS** tới file nhạc (Google usercontent).  
2. Extension **tải nhị phân** → **data URL** → truyền về UI.  
3. User thấy/ nghe **cùng nội dung** đã tải (nếu không lỗi cache player — đã xử lý bằng `load()`).

Tức là: **file cuối để nghe** = bản đã `fetch` thành công, không còn phụ thuộc URL gốc sau khi đã embed vào data URL.

---

## 3. Làm sao có **file .mp3 / .wav trên đĩa**?

Hiện tại UI **không** có nút “Lưu file”. Để có file thật, có thể:

### Cách A — Mở rộng extension (gợi ý kỹ thuật)

- Trong side panel, từ data URL:
  - `fetch(dataUrl)` → `blob()` → `URL.createObjectURL(blob)`  
  - Tạo `<a download="ten.mp3" href="blob:...">` và `.click()`, hoặc dùng `chrome.downloads.download` với URL blob (cần quyền `downloads` nếu dùng API download).

### Cách B — Người dùng thủ công

- Dùng DevTools / Network trên tab Gemini (không nằm trong luồng API-only của extension này).

### Cách C — Giữ nguyên preview

- Chỉ cần nghe trong side panel — **data URL trên `<audio>`** đã là “bản cuối” cho mục đích nghe.

---

## 4. Tóm tắt một dòng

| Câu hỏi | Trả lời ngắn |
|---------|----------------|
| Data URL từ đâu? | SW (hoặc tab Gemini) `fetch` file nhạc → base64 → `data:audio/...;base64,...` |
| File audio sau cùng để nghe? | Gán data URL đó vào `<audio>` — không cần file trên đĩa. |
| File `.mp3` lưu máy? | Chưa có trong extension; cần thêm bước xuất Blob / `download`. |

Xem thêm: [data-url.md](./data-url.md) về cách tạo data URL.
