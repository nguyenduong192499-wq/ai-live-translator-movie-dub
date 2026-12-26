'use client';

import React, { useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  Copy,
  Maximize2,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import { MovieTranslator } from '@/lib/movieTranslator';
import {
  LANGUAGES,
  type HistoryItem,
  type ProviderCredentials,
  type TranslationProvider,
  type TranslationTone,
} from '@/types/translator';

const QUICK_PHRASES = [
  'Xin chào, bạn khỏe không?',
  'Tôi muốn xem bộ phim này có phụ đề tiếng Việt.',
  'Cảm ơn bạn rất nhiều!',
  'Xin lỗi, bạn có thể nói chậm lại được không?',
];

export function TextTranslateTab({
  credentials,
  onSaveHistory,
}: {
  credentials: ProviderCredentials;
  onSaveHistory: (item: HistoryItem) => void;
}) {
  const translator = useMemo(() => new MovieTranslator(), []);

  const [sourceLang, setSourceLang] = useState('vi-VN');
  const [targetLang, setTargetLang] = useState('en-US');
  const [provider, setProvider] = useState<TranslationProvider>('free-auto');
  const [tone, setTone] = useState<TranslationTone>('natural');
  const [inputText, setInputText] = useState('');
  const [outputText, setOutputText] = useState('');
  const [meta, setMeta] = useState<{ latencyMs: number; engineLabel: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  const handleSwap = () => {
    setSourceLang(targetLang);
    setTargetLang(sourceLang);
    if (outputText) {
      setInputText(outputText);
      setOutputText(inputText);
    }
  };

  const handleTranslate = async (overrideText?: string) => {
    const text = (overrideText ?? inputText).trim();
    if (!text) return;
    setLoading(true);
    try {
      const res = await translator.translate({
        text,
        sourceLang,
        targetLang,
        provider,
        credentials,
        tone,
      });
      setOutputText(res.translated);
      setMeta({ latencyMs: res.latencyMs, engineLabel: res.engineLabel });
      onSaveHistory({
        id: `${Date.now()}`,
        sourceLang,
        targetLang,
        original: text,
        translated: res.translated,
        timestamp: Date.now(),
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSpeak = (text: string, lang: string) => {
    if (!text || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    window.speechSynthesis.speak(u);
  };

  const handleCopy = async () => {
    if (!outputText) return;
    try {
      await navigator.clipboard.writeText(outputText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Ignore
    }
  };

  return (
    <div className="space-y-4">
      {/* Language Selector */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-2.5">
        <select
          value={sourceLang}
          onChange={(e) => setSourceLang(e.target.value)}
          className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs font-semibold text-white outline-none"
        >
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.flag} {l.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          onClick={handleSwap}
          className="rounded-xl border border-zinc-700 bg-zinc-950 p-2 text-zinc-300 hover:border-blue-500 hover:text-white"
          title="Hoán đổi ngôn ngữ"
        >
          <ArrowLeftRight className="h-4 w-4" />
        </button>

        <select
          value={targetLang}
          onChange={(e) => setTargetLang(e.target.value)}
          className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs font-semibold text-white outline-none"
        >
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.flag} {l.label}
            </option>
          ))}
        </select>
      </div>

      {/* Input Card */}
      <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-3.5">
        <textarea
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          rows={4}
          placeholder="Nhập văn bản cần dịch không giới hạn..."
          className="w-full resize-none rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-sm text-white placeholder-zinc-500 outline-none focus:border-blue-500"
        />

        <div className="grid grid-cols-2 gap-2">
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as TranslationProvider)}
            className="rounded-xl border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-200"
          >
            <option value="free-auto">Model: Tự động (Miễn phí)</option>
            <option value="gemini">Model: Gemini Flash</option>
            <option value="groq">Model: Groq Llama 3.3</option>
            <option value="openai">Model: GPT-4o-mini</option>
            <option value="offline">Model: Ngoại tuyến</option>
          </select>

          <select
            value={tone}
            onChange={(e) => setTone(e.target.value as TranslationTone)}
            className="rounded-xl border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-200"
          >
            <option value="natural">Phong cách: Tự nhiên</option>
            <option value="movie">Phong cách: Thoại phim</option>
            <option value="formal">Phong cách: Trang trọng</option>
            <option value="casual">Phong cách: Thân mật</option>
          </select>
        </div>

        <button
          type="button"
          disabled={loading || !inputText.trim()}
          onClick={() => void handleTranslate()}
          className="flex w-full items-center justify-center gap-2 rounded-2xl bg-blue-600 py-3 text-sm font-bold text-white shadow-lg shadow-blue-600/20 disabled:opacity-40"
        >
          <Sparkles className="h-4 w-4" />
          <span>{loading ? 'Đang dịch...' : 'Dịch ngay'}</span>
        </button>
      </div>

      {/* Result Card */}
      {outputText && (
        <div className="space-y-3 rounded-2xl border border-blue-500/30 bg-zinc-950 p-4">
          <p className="text-base font-semibold leading-relaxed text-white">
            {outputText}
          </p>

          <div className="flex items-center justify-between border-t border-zinc-800 pt-2.5">
            <span className="text-[11px] text-zinc-400">
              {meta ? `${meta.engineLabel} • ${meta.latencyMs}ms` : ''}
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleSpeak(outputText, targetLang)}
                className="rounded-lg bg-zinc-900 p-2 text-zinc-300 hover:text-white"
                title="Đọc to"
              >
                <Volume2 className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => void handleCopy()}
                className="rounded-lg bg-zinc-900 p-2 text-zinc-300 hover:text-white"
                title="Sao chép"
              >
                {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => setFullscreen(true)}
                className="rounded-lg bg-zinc-900 p-2 text-zinc-300 hover:text-white"
                title="Phóng to toàn màn hình"
              >
                <Maximize2 className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Quick Phrases */}
      <div className="space-y-2 rounded-2xl border border-zinc-800 bg-zinc-900/40 p-3.5">
        <div className="text-xs font-bold text-zinc-300">Mẫu câu nhanh</div>
        <div className="flex flex-wrap gap-1.5">
          {QUICK_PHRASES.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => {
                setInputText(p);
                void handleTranslate(p);
              }}
              className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-300 hover:border-blue-500/50 hover:text-white"
            >
              {p}
            </button>
          ))}
        </div>
      </div>

      {/* Fullscreen Display */}
      {fullscreen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-between bg-black p-6">
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setFullscreen(false)}
              className="rounded-xl bg-zinc-800 p-2.5 text-white"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <p className="my-auto text-center text-3xl font-extrabold leading-snug text-white sm:text-5xl">
            {outputText}
          </p>
          <div />
        </div>
      )}
    </div>
  );
}
