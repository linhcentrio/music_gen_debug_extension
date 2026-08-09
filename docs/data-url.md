# Data URL được tạo ra như thế nào?

Trong extension này, **data URL** là chuỗi dạng:

```text
data:<MIME>;base64,<chuỗi_base64_của_toàn_bộ_file_nhị_phân>
```

Ví dụ MIME thường gặp: `audio/mpeg` (MP3), `video/mp4` (MP4).

---

## 1. Data URL xuất hiện ở đâu trong code?

Luồng chính:

1. **`downloadOneUrlToDataUrl()`** (`music-audio-stream.js`)  
   - Nhận một URL hợp lệ tới `contribution.usercontent.google.com/.../download?c=...`.
2. **`tryDownloadInServiceWorker()`**  
   - `fetch(url)` trong **service worker** → `arrayBuffer()` → kiểm tra không phải HTML giả → encode base64.
3. Nếu SW thất bại → **`fetchUsercontentAsDataUrlInGeminiTab()`** (`usercontent-tab-fetch.js`)  
   - Tải trong ngữ cảnh tab Gemini, vẫn trả về **data URL** (hoặc tương đương để gán `src`).

Công thức tạo chuỗi (trong SW):

```text
data:${mime};base64,${btoa(binary)}
```

`mime` lấy từ header `Content-Type` (đã qua `normalizeMediaMime`); nếu server trả `text/html` nhưng buffer là MP3/MP4 thì vẫn lọc bằng magic byte (`isBinaryMediaBuffer`).

---

## 2. Tại sao phải dùng data URL?

- **Service worker** cần đưa **nội dung file đã tải** về **side panel** qua `chrome.runtime.sendMessage`.
- Message JSON **không** truyền trực tiếp `ArrayBuffer` lớn một cách tối ưu; cách đơn giản là **một chuỗi** mà `<audio>` đọc được: **data URL**.
- Side panel gán: `audio.src = result.base64` (sau `setAudioDataUrl()` để reset player).

---

## 3. Các bước kỹ thuật (tóm tắt)

| Bước | Việc làm |
|------|----------|
| Lấy URL | Từ `StreamGenerate` / poll `batchexecute` → `extractUsercontentDownloadUrls` |
| Chọn URL | `downloadBestMediaUrl` → lọc `.mp3`, probe/heuristic → **một** URL tải |
| Cookie / auth | `buildCookieHeaderForDownloadUrl` + `SAPISIDHASH` (session Google) |
| Fetch | Thử nhiều kiểu: cookie thủ công, thêm Authorization, `credentials: 'include'` |
| An toàn | Bỏ response nếu giống HTML; chỉ chấp nhận buffer giống MP3/MP4/OGG/WAV |
| Encode | `Uint8Array` → `btoa` theo chunk (hàm `ab2b64`) |

---

## 4. `base64Parts` (ít dùng)

Khi có nhiều chunk cần ghép WAV, side panel có thể nhận mảng data URL và gọi `mergeAudioDataUrlsToSingleWav()` (`audio-merge.js`) → một data URL `audio/wav`. Luồng API hiện tại thường trả **một** `base64` duy nhất.

---

## 5. Giới hạn cần biết

- Data URL **rất dài** (vài MB nhạc → vài MB chuỗi base64 trong RAM).
- Không phải “link cố định”: mỗi lần tải lại là một chuỗi mới (nội dung giống thì base64 giống).

Tài liệu tiếp: [file-audio-cuoi-cung.md](./file-audio-cuoi-cung.md) — “file audio sau cùng” trong UI và file trên đĩa.
