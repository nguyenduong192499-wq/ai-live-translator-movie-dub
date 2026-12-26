# AI Live Translator — Dịch & Lồng Tiếng Phim PiP (PWA)

Ứng dụng web PWA dành cho **Android (Chrome)** và **iPhone (Safari)** với tính năng nổi bật:
- **Phụ Đề Nổi Picture-in-Picture (PiP)** đè lên màn hình khi xem YouTube, Netflix, TikTok, VLC...
- **Lồng Tiếng Trực Tiếp** bằng giọng Việt (tự tăng tốc đuổi kịp nhịp phim, chống vọng tiếng khi dùng loa ngoài, chế độ tai nghe liên tục, hỗ trợ OpenAI TTS).
- **Thuyết Minh File Phim Trên Máy** với **Audio Ducking** (tự giảm âm lượng tiếng phim gốc xuống 20% khi giọng lồng tiếng đọc).
- **Dịch AI Miễn Phí Unlimited** (không cần API key) + hỗ trợ BYOK (Groq Whisper + Llama 3.3, Gemini 2.0 Flash, OpenAI GPT-4o-mini).
- **Hội Thoại 2 Chiều (Mặt đối mặt)** xoay ngược 180°.

## Chạy cục bộ
```bash
npm install
npm run dev
```

## Build tĩnh (GitHub Pages / Vercel)
```bash
npm run build
```
