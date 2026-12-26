'use client';

import React, { useMemo, useRef, useState } from 'react';
import { Mic, Square, Volume2 } from 'lucide-react';
import { MovieTranslator } from '@/lib/movieTranslator';
import { LANGUAGES, type ProviderCredentials } from '@/types/translator';

interface SimpleRecognition {
  lang: string;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<{ 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((ev: { error: string }) => void) | null;
  start: () => void;
  stop: () => void;
}

type RecCtor = new () => SimpleRecognition;

export function VoiceConversationTab({
  credentials,
}: {
  credentials: ProviderCredentials;
}) {
  const translator = useMemo(() => new MovieTranslator(), []);

  const [langA, setLangA] = useState('vi-VN');
  const [langB, setLangB] = useState('en-US');
  const [textA, setTextA] = useState('Chạm Micro để nói...');
  const [textB, setTextB] = useState('Tap Microphone to speak...');
  const [listeningSide, setListeningSide] = useState<'A' | 'B' | null>(null);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<SimpleRecognition | null>(null);

  const speak = (text: string, lang: string) => {
    if (!autoSpeak || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    window.speechSynthesis.speak(u);
  };

  const stopListening = () => {
    try {
      recRef.current?.stop();
    } catch {
      // Ignore
    }
    recRef.current = null;
    setListeningSide(null);
  };

  const startSide = (side: 'A' | 'B') => {
    setError(null);
    if (listeningSide === side) {
      stopListening();
      return;
    }
    stopListening();

    const win = window as unknown as {
      SpeechRecognition?: RecCtor;
      webkitSpeechRecognition?: RecCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      setError('Trình duyệt hiện tại chưa hỗ trợ Web Speech API.');
      return;
    }

    const srcLang = side === 'A' ? langA : langB;
    const tgtLang = side === 'A' ? langB : langA;
    const rec = new Ctor();
    rec.lang = srcLang;
    rec.interimResults = false;

    rec.onresult = async (ev) => {
      const spoken = ev.results[0]?.[0]?.transcript?.trim() ?? '';
      if (!spoken) return;
      if (side === 'A') setTextA(spoken);
      else setTextB(spoken);

      const res = await translator.translate({
        text: spoken,
        sourceLang: srcLang,
        targetLang: tgtLang,
        provider: credentials.geminiApiKey ? 'gemini' : 'free-auto',
        credentials,
        tone: 'natural',
      });
      if (side === 'A') setTextB(res.translated);
      else setTextA(res.translated);
      speak(res.translated, tgtLang);
    };

    rec.onerror = (ev) => {
      if (ev.error === 'not-allowed') setError('Chưa cấp quyền Micro.');
      setListeningSide(null);
    };
    rec.onend = () => setListeningSide(null);

    recRef.current = rec;
    setListeningSide(side);
    rec.start();
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between rounded-2xl border border-zinc-800 bg-zinc-900/60 px-3.5 py-2.5">
        <span className="text-xs font-bold text-zinc-200">
          Hội thoại 2 người (Mặt đối mặt)
        </span>
        <button
          type="button"
          onClick={() => setAutoSpeak((v) => !v)}
          className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-xs font-semibold ${
            autoSpeak
              ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40'
              : 'bg-zinc-900 text-zinc-400 border border-zinc-800'
          }`}
        >
          <Volume2 className="h-3.5 w-3.5" />
          <span>{autoSpeak ? 'Loa BẬT' : 'Loa TẮT'}</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
          {error}
        </div>
      )}

      {/* Top Half (Rotated 180deg for face-to-face partner) */}
      <div className="rotate-180 rounded-2xl border border-purple-500/30 bg-zinc-950 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <select
            value={langB}
            onChange={(e) => setLangB(e.target.value)}
            className="rounded-xl border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-white"
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.flag} {l.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => startSide('B')}
            className={`flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white ${
              listeningSide === 'B' ? 'bg-red-600 animate-pulse' : 'bg-purple-600'
            }`}
          >
            {listeningSide === 'B' ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
            <span>{listeningSide === 'B' ? 'Dừng' : 'Nói'}</span>
          </button>
        </div>
        <p className="min-h-[72px] text-base font-semibold text-purple-200">{textB}</p>
      </div>

      {/* Bottom Half (User) */}
      <div className="rounded-2xl border border-blue-500/30 bg-zinc-950 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <select
            value={langA}
            onChange={(e) => setLangA(e.target.value)}
            className="rounded-xl border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-white"
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.flag} {l.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => startSide('A')}
            className={`flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold text-white ${
              listeningSide === 'A' ? 'bg-red-600 animate-pulse' : 'bg-blue-600'
            }`}
          >
            {listeningSide === 'A' ? <Square className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
            <span>{listeningSide === 'A' ? 'Dừng' : 'Nói'}</span>
          </button>
        </div>
        <p className="min-h-[72px] text-base font-semibold text-blue-200">{textA}</p>
      </div>
    </div>
  );
}
