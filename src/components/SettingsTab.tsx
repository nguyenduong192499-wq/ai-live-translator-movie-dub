'use client';

import React, { useState } from 'react';
import { CheckCircle2, Download, KeyRound, Smartphone, Trash2, Wifi } from 'lucide-react';
import { MovieTranslator } from '@/lib/movieTranslator';
import type { HistoryItem, ProviderCredentials } from '@/types/translator';

export function SettingsTab({
  credentials,
  onChangeCredentials,
  history,
  onClearHistory,
}: {
  credentials: ProviderCredentials;
  onChangeCredentials: (next: ProviderCredentials) => void;
  history: HistoryItem[];
  onClearHistory: () => void;
}) {
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const handleTestFree = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const tr = new MovieTranslator();
      const res = await tr.translate({
        text: 'Hello, movie dubbing is ready!',
        sourceLang: 'en-US',
        targetLang: 'vi-VN',
        provider: 'free-auto',
        credentials,
      });
      setTestResult(`Kết nối thành công (${res.engineLabel} • ${res.latencyMs}ms): "${res.translated}"`);
    } catch {
      setTestResult('Không thể kết nối mạng. App sẽ tự chuyển sang chế độ Ngoại tuyến.');
    } finally {
      setTesting(false);
    }
  };

  const handleExport = () => {
    const blob = new Blob([JSON.stringify(history, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ai-translator-history.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Free Engine Test */}
      <div className="space-y-2.5 rounded-2xl border border-emerald-500/30 bg-zinc-900/60 p-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wifi className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-bold text-white">Chế độ Miễn phí Unlimited</h2>
          </div>
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTestFree()}
            className="rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50"
          >
            {testing ? 'Đang kiểm tra...' : 'Test Miễn phí'}
          </button>
        </div>
        <p className="text-xs text-zinc-400">
          Hoạt động ngay không cần API Key. Nếu muốn dịch thoại phim tự nhiên hơn và lọc nhạc nền chuẩn bằng Whisper, bạn có thể nhập thêm Key bên dưới.
        </p>
        {testResult && (
          <div className="flex items-start gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-2.5 text-xs text-emerald-300">
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{testResult}</span>
          </div>
        )}
      </div>

      {/* BYOK Keys */}
      <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-4">
        <div className="flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-amber-400" />
          <h2 className="text-sm font-bold text-white">API Key tùy chọn (lưu an toàn trên máy bạn)</h2>
        </div>

        <div>
          <label className="mb-1 block text-xs text-zinc-400">
            Groq API Key (Khuyên dùng cho phim: Whisper Turbo + Llama 3.3 siêu nhanh)
          </label>
          <input
            type="password"
            value={credentials.groqApiKey}
            onChange={(e) =>
              onChangeCredentials({ ...credentials, groqApiKey: e.target.value })
            }
            placeholder="gsk_..."
            className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white outline-none focus:border-amber-400"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs text-zinc-400">
            Google Gemini API Key (Dịch ngữ cảnh thoại phim mượt)
          </label>
          <input
            type="password"
            value={credentials.geminiApiKey}
            onChange={(e) =>
              onChangeCredentials({ ...credentials, geminiApiKey: e.target.value })
            }
            placeholder="AIza..."
            className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white outline-none focus:border-amber-400"
          />
        </div>

        <div>
          <label className="mb-1 block text-xs text-zinc-400">
            OpenAI API Key (GPT-4o-mini + Whisper + Giọng lồng tiếng AI TTS)
          </label>
          <input
            type="password"
            value={credentials.openaiApiKey}
            onChange={(e) =>
              onChangeCredentials({ ...credentials, openaiApiKey: e.target.value })
            }
            placeholder="sk-..."
            className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white outline-none focus:border-amber-400"
          />
        </div>
      </div>

      {/* PWA Installation Guide */}
      <div className="space-y-2 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-4 text-xs text-zinc-400">
        <div className="flex items-center gap-2 font-bold text-white">
          <Smartphone className="h-4 w-4 text-blue-400" />
          <span>Cài làm ứng dụng toàn màn hình (PWA)</span>
        </div>
        <p>
          • <strong className="text-zinc-200">iPhone (Safari):</strong> Mở link bằng Safari → chạm nút{' '}
          <strong className="text-white">Chia sẻ (↑)</strong> → chọn{' '}
          <strong className="text-white">Thêm vào Màn hình chính</strong>.
        </p>
        <p>
          • <strong className="text-zinc-200">Android (Chrome):</strong> Chạm biểu tượng{' '}
          <strong className="text-white">⋮</strong> góc trên phải → chọn{' '}
          <strong className="text-white">Cài đặt ứng dụng / Thêm vào màn hình chính</strong>.
        </p>
      </div>

      {/* Data Controls */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={handleExport}
          className="flex items-center justify-center gap-1.5 rounded-xl border border-zinc-800 bg-zinc-900 py-2.5 text-xs font-semibold text-zinc-200 hover:bg-zinc-800"
        >
          <Download className="h-4 w-4" />
          <span>Xuất lịch sử ({history.length})</span>
        </button>
        <button
          type="button"
          onClick={onClearHistory}
          className="flex items-center justify-center gap-1.5 rounded-xl border border-red-500/30 bg-red-500/10 py-2.5 text-xs font-semibold text-red-300 hover:bg-red-500/20"
        >
          <Trash2 className="h-4 w-4" />
          <span>Xóa lịch sử</span>
        </button>
      </div>
    </div>
  );
}
