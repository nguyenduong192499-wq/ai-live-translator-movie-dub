'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  ClipboardPaste,
  Film,
  Headphones,
  Maximize2,
  Mic,
  MicOff,
  PictureInPicture2,
  Play,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
  Youtube,
} from 'lucide-react';
import { useMovieDubbing } from '@/hooks/useMovieDubbing';
import {
  LANGUAGES,
  type DubbingSourceMode,
  type ProviderCredentials,
} from '@/types/translator';

interface YtPlayerLike {
  playVideo: () => void;
  pauseVideo: () => void;
  setVolume: (vol: number) => void;
  destroy: () => void;
  loadVideoById?: (videoId: string) => void;
}

interface YtApiWindow extends Window {
  YT?: {
    Player: new (
      el: HTMLElement,
      opts: {
        videoId: string;
        width?: string;
        height?: string;
        playerVars?: Record<string, number | string>;
        events?: {
          onReady?: () => void;
          onStateChange?: (ev: { data: number }) => void;
        };
      }
    ) => YtPlayerLike;
  };
  onYouTubeIframeAPIReady?: () => void;
}

interface LocalVideoAudioGraph {
  ctx: AudioContext;
  gainNode: GainNode;
  streamDest: MediaStreamAudioDestinationNode;
}

function extractYouTubeVideoId(raw: string): string | null {
  const text = raw.trim();
  if (!text) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(text)) return text;

  const patterns = [
    /(?:youtube\.com\/watch\?(?:[^&\s]+&)*v=)([a-zA-Z0-9_-]{11})/,
    /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/live\/)([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m?.[1]) return m[1];
  }
  return null;
}

export function MovieDubTab({
  credentials,
  onSaveGroqKey,
}: {
  credentials: ProviderCredentials;
  onSaveGroqKey?: (key: string) => void;
}) {
  const {
    settings,
    status,
    pipState,
    currentCue,
    history,
    voices,
    demoRunning,
    pipVideoRef,
    previewCanvasRef,
    updateSettings,
    startDubbing,
    stopDubbing,
    toggleDemo,
    togglePip,
    replayCue,
    attachLocalVideoForDucking,
    setDuckCallback,
    clearHistory,
  } = useMovieDubbing(credentials);

  const [sourceMode, setSourceMode] = useState<DubbingSourceMode>('youtube-in-app');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [cinemaFullscreen, setCinemaFullscreen] = useState(false);
  const [localVideoUrl, setLocalVideoUrl] = useState<string | null>(null);
  const [localVideoName, setLocalVideoName] = useState('');
  const [quickGroqInput, setQuickGroqInput] = useState('');
  const [youtubeInput, setYoutubeInput] = useState('');
  const [youtubeVideoId, setYoutubeVideoId] = useState<string | null>(null);
  const [youtubeError, setYoutubeError] = useState<string | null>(null);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const localAudioGraphRef = useRef<WeakMap<HTMLVideoElement, LocalVideoAudioGraph>>(new WeakMap());

  // YouTube IFrame Player API refs
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YtPlayerLike | null>(null);
  const ytAutoResumeUntilRef = useRef<number>(0);

  useEffect(() => {
    return () => {
      if (localVideoUrl) URL.revokeObjectURL(localVideoUrl);
    };
  }, [localVideoUrl]);

  // Mount & manage YouTube IFrame Player API cleanly
  useEffect(() => {
    if (sourceMode !== 'youtube-in-app' || !youtubeVideoId || !ytContainerRef.current) {
      return;
    }

    const win = window as YtApiWindow;
    let cancelled = false;

    const mountPlayer = () => {
      if (cancelled || !ytContainerRef.current || !win.YT?.Player) return;
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // Ignore
        }
        ytPlayerRef.current = null;
      }
      ytContainerRef.current.innerHTML = '';
      const target = document.createElement('div');
      ytContainerRef.current.appendChild(target);

      ytPlayerRef.current = new win.YT.Player(target, {
        videoId: youtubeVideoId,
        width: '100%',
        height: '100%',
        playerVars: {
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
        },
        events: {
          onStateChange: (ev) => {
            // YT.PlayerState.PAUSED === 2: if iOS paused YouTube right as mic started, auto-resume!
            if (ev.data === 2 && Date.now() < ytAutoResumeUntilRef.current) {
              setTimeout(() => {
                try {
                  ytPlayerRef.current?.playVideo();
                } catch {
                  // Ignore
                }
              }, 220);
            }
          },
        },
      });
    };

    if (win.YT?.Player) {
      mountPlayer();
    } else {
      const existing = document.querySelector(
        'script[src="https://www.youtube.com/iframe_api"]'
      );
      const prevCallback = win.onYouTubeIframeAPIReady;
      win.onYouTubeIframeAPIReady = () => {
        prevCallback?.();
        mountPlayer();
      };
      if (!existing) {
        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        document.body.appendChild(script);
      }
    }

    return () => {
      cancelled = true;
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // Ignore
        }
        ytPlayerRef.current = null;
      }
    };
  }, [sourceMode, youtubeVideoId]);

  const handleLoadYoutubeUrl = (rawValue: string) => {
    setYoutubeInput(rawValue);
    const id = extractYouTubeVideoId(rawValue);
    if (id) {
      setYoutubeVideoId(id);
      setYoutubeError(null);
    } else if (rawValue.trim()) {
      setYoutubeError('Chưa nhận diện được link YouTube. Hãy copy link từ nút Chia sẻ trên YouTube.');
    } else {
      setYoutubeError(null);
    }
  };

  const handlePasteYoutube = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip) handleLoadYoutubeUrl(clip);
    } catch {
      setYoutubeError('Hãy chạm giữ vào ô bên cạnh rồi chọn "Dán" để dán link YouTube.');
    }
  };

  const handlePasteGroqKey = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (clip && clip.trim()) {
        const clean = clip.trim();
        if (clean.startsWith('gsk_') && onSaveGroqKey) {
          onSaveGroqKey(clean);
          setQuickGroqInput('');
        } else {
          setQuickGroqInput(clean);
        }
      }
    } catch {
      // Manual paste fallback
    }
  };

  const handleStartYouTubeDubbing = async () => {
    attachLocalVideoForDucking(null);
    setDuckCallback((ducked, targetVol) => {
      try {
        ytPlayerRef.current?.setVolume(ducked ? Math.round(targetVol * 100) : 100);
      } catch {
        // Ignore
      }
    });

    // CRITICAL iOS ORDER: Start mic/recognizer FIRST, then resume YouTube video!
    ytAutoResumeUntilRef.current = Date.now() + 2600;
    const started = await startDubbing({ openPipImmediately: false });
    if (started && ytPlayerRef.current) {
      setTimeout(() => {
        try {
          ytPlayerRef.current?.playVideo();
        } catch {
          // Ignore
        }
      }, 380);
    }
  };

  const handleSelectLocalVideo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localVideoUrl) URL.revokeObjectURL(localVideoUrl);
    setLocalVideoUrl(URL.createObjectURL(file));
    setLocalVideoName(file.name);
  };

  /**
   * Captures audio directly from the local <video> element via Web Audio API
   * (AudioContext.createMediaElementSource + GainNode + MediaStreamDestination).
   *
   * Works on BOTH iPhone Safari AND Android Chrome:
   * - ZERO microphone opened -> iOS NEVER pauses the video!
   * - Real volume ducking via GainNode (since video.volume is read-only on iOS)!
   * - Works cleanly with AirPods / Bluetooth headphones!
   */
  const getOrCreateLocalVideoAudioGraph = (
    videoEl: HTMLVideoElement
  ): LocalVideoAudioGraph | null => {
    const existing = localAudioGraphRef.current.get(videoEl);
    if (existing) {
      if (existing.ctx.state === 'suspended') {
        void existing.ctx.resume().catch(() => undefined);
      }
      return existing;
    }

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;

      const ctx = new AudioCtx();
      const source = ctx.createMediaElementSource(videoEl);
      const gainNode = ctx.createGain();
      const streamDest = ctx.createMediaStreamDestination();

      gainNode.gain.value = 1.0;
      source.connect(gainNode);
      gainNode.connect(ctx.destination); // User hears movie with real iOS ducking!
      source.connect(streamDest);        // Clean unducked stream sent to Whisper!

      const graph: LocalVideoAudioGraph = { ctx, gainNode, streamDest };
      localAudioGraphRef.current.set(videoEl, graph);
      return graph;
    } catch {
      return null;
    }
  };

  const handleStartLocalVideo = async () => {
    const videoEl = localVideoRef.current;
    if (!videoEl) return;

    attachLocalVideoForDucking(videoEl);
    const hasWhisperKey = Boolean(
      credentials.groqApiKey.trim() || credentials.openaiApiKey.trim()
    );

    let externalStream: MediaStream | null = null;
    const graph = getOrCreateLocalVideoAudioGraph(videoEl);

    if (graph) {
      if (graph.ctx.state === 'suspended') {
        await graph.ctx.resume().catch(() => undefined);
      }
      // Real iOS-compatible ducking via Web Audio GainNode
      setDuckCallback((ducked, targetVol) => {
        try {
          graph.gainNode.gain.setTargetAtTime(
            ducked ? targetVol : 1.0,
            graph.ctx.currentTime,
            0.08
          );
        } catch {
          graph.gainNode.gain.value = ducked ? targetVol : 1.0;
        }
      });

      if (hasWhisperKey) {
        externalStream = graph.streamDest.stream;
      }
    } else {
      setDuckCallback(undefined);
    }

    // Start recognizer FIRST (if mic needed), then play video so iOS doesn't pause it!
    await startDubbing({ openPipImmediately: false, externalStream });

    try {
      await videoEl.play();
    } catch {
      // User can tap play directly on video controls if autoplay blocked
    }
  };

  return (
    <div className="space-y-4">
      {/* Hidden PiP video stream source (NO autoPlay so it never steals iOS audio session!) */}
      <video
        ref={pipVideoRef}
        muted
        playsInline
        aria-hidden="true"
        className="fixed -left-[9999px] top-0 h-[140px] w-[430px] opacity-0 pointer-events-none"
      />

      {/* 3-Mode Switcher */}
      <div className="grid grid-cols-3 gap-1 rounded-2xl border border-zinc-800 bg-zinc-950 p-1">
        <button
          type="button"
          onClick={() => {
            stopDubbing();
            setDuckCallback(undefined);
            setSourceMode('youtube-in-app');
          }}
          className={`flex items-center justify-center gap-1 rounded-xl py-2.5 text-[11px] font-bold transition ${
            sourceMode === 'youtube-in-app'
              ? 'bg-gradient-to-r from-amber-400 to-orange-500 text-black shadow'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Youtube className="h-3.5 w-3.5 shrink-0" />
          <span>Link YouTube</span>
        </button>
        <button
          type="button"
          onClick={() => {
            stopDubbing();
            setDuckCallback(undefined);
            setSourceMode('screen-overlay');
          }}
          className={`flex items-center justify-center gap-1 rounded-xl py-2.5 text-[11px] font-bold transition ${
            sourceMode === 'screen-overlay'
              ? 'bg-gradient-to-r from-amber-400 to-orange-500 text-black shadow'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <PictureInPicture2 className="h-3.5 w-3.5 shrink-0" />
          <span>Nổi PiP</span>
        </button>
        <button
          type="button"
          onClick={() => {
            stopDubbing();
            setDuckCallback(undefined);
            setSourceMode('local-video');
          }}
          className={`flex items-center justify-center gap-1 rounded-xl py-2.5 text-[11px] font-bold transition ${
            sourceMode === 'local-video'
              ? 'bg-gradient-to-r from-amber-400 to-orange-500 text-black shadow'
              : 'text-zinc-400 hover:text-zinc-200'
          }`}
        >
          <Film className="h-3.5 w-3.5 shrink-0" />
          <span>File phim</span>
        </button>
      </div>

      {/* Language Bar */}
      <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-2 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3">
        <div>
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            Tiếng trong phim
          </label>
          <select
            value={settings.sourceLang}
            onChange={(e) => updateSettings({ sourceLang: e.target.value })}
            className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs font-medium text-white outline-none focus:border-amber-400"
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.flag} {l.label}
              </option>
            ))}
          </select>
        </div>

        <span className="pb-2 text-zinc-500 font-bold">→</span>

        <div>
          <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
            Giọng lồng tiếng
          </label>
          <select
            value={settings.targetLang}
            onChange={(e) => updateSettings({ targetLang: e.target.value })}
            className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs font-medium text-white outline-none focus:border-amber-400"
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.flag} {l.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* MODE 1: Watch & Dub YouTube Directly In-App (YouTube Player API) */}
      {sourceMode === 'youtube-in-app' && (
        <div className="space-y-2.5 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-amber-300">
              Xem YouTube ngay trong app (Tự phát tiếp &amp; tự hạ tiếng gốc)
            </span>
          </div>
          <div className="flex gap-2">
            <input
              type="text"
              value={youtubeInput}
              onChange={(e) => handleLoadYoutubeUrl(e.target.value)}
              placeholder="Dán link YouTube (watch, youtu.be, shorts)..."
              className="flex-1 rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-amber-400"
            />
            <button
              type="button"
              onClick={() => void handlePasteYoutube()}
              className="flex shrink-0 items-center gap-1 rounded-xl bg-zinc-800 px-3 py-2 text-xs font-bold text-white hover:bg-zinc-700"
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              <span>Dán</span>
            </button>
          </div>
          {youtubeError && (
            <p className="text-[11px] text-amber-300">{youtubeError}</p>
          )}
          {youtubeVideoId ? (
            <div
              ref={ytContainerRef}
              className="relative aspect-video w-full overflow-hidden rounded-xl bg-black border border-zinc-800 [&>iframe]:h-full [&>iframe]:w-full"
            />
          ) : (
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Trên YouTube bấm <strong>Chia sẻ → Sao chép liên kết</strong> rồi bấm{' '}
              <strong className="text-white">Dán</strong> ở trên. Sau đó bấm nút{' '}
              <strong className="text-amber-300">Bắt đầu Dịch &amp; Lồng Tiếng</strong> trước rồi bấm Play trên phim (video sẽ chạy mượt không bị đứng!).
            </p>
          )}
        </div>
      )}

      {/* MODE 3: Local Video Ducking Mode (Direct Web Audio capture — ZERO mic freeze on iPhone!) */}
      {sourceMode === 'local-video' && (
        <div className="space-y-3 rounded-2xl border border-zinc-800 bg-zinc-900/60 p-3">
          {!localVideoUrl ? (
            <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-zinc-700 bg-zinc-950/80 px-4 py-7 text-center hover:border-amber-400/60">
              <Upload className="h-7 w-7 text-amber-400" />
              <div className="text-sm font-bold">Chọn file phim trên điện thoại</div>
              <p className="text-xs text-zinc-400">
                Hỗ trợ MP4, WebM, MOV. Thu âm trực tiếp từ file phim (không cần Micro khi có Groq Key) &amp; tự hạ tiếng gốc trên cả iPhone!
              </p>
              <input
                type="file"
                accept="video/*"
                onChange={handleSelectLocalVideo}
                className="hidden"
              />
            </label>
          ) : (
            <div className="space-y-2">
              <div className="relative overflow-hidden rounded-xl bg-black">
                <video
                  ref={localVideoRef}
                  src={localVideoUrl}
                  controls
                  playsInline
                  className="max-h-60 w-full object-contain"
                />
                {currentCue?.translated && (
                  <div className="pointer-events-none absolute inset-x-3 bottom-11 rounded-lg bg-black/80 px-3 py-1.5 text-center backdrop-blur-sm">
                    {settings.showOriginalInPip && currentCue.original && (
                      <p className="text-[11px] text-zinc-300 line-clamp-1">
                        {currentCue.original}
                      </p>
                    )}
                    <p className="text-sm font-bold text-yellow-300">
                      {currentCue.translated}
                    </p>
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span className="truncate">{localVideoName}</span>
                <label className="shrink-0 cursor-pointer text-amber-400 hover:underline">
                  Đổi phim
                  <input
                    type="file"
                    accept="video/*"
                    onChange={handleSelectLocalVideo}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Live Subtitle Canvas Preview */}
      <div className="rounded-2xl border border-zinc-800 bg-zinc-950 p-3 shadow-xl">
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                status.isSpeaking
                  ? 'animate-pulse bg-yellow-400'
                  : status.isListening
                    ? 'animate-pulse bg-emerald-400'
                    : 'bg-zinc-600'
              }`}
            />
            <span className="text-xs font-semibold text-zinc-300">
              {status.isSpeaking
                ? 'Đang đọc lồng tiếng...'
                : status.isTranslating
                  ? 'Đang dịch thoại...'
                  : status.isListening
                    ? status.echoMuted
                      ? 'Tạm ngắt mic chống vọng'
                      : `Đang nghe phim (${Math.round(status.audioLevel * 100)}%)`
                    : 'Khung phụ đề trực tiếp'}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {pipState.active && (
              <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                PiP ĐANG NỔI
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowAdvanced((v) => !v)}
              className={`rounded-lg border p-1.5 transition ${
                showAdvanced
                  ? 'border-amber-400/60 bg-amber-400/15 text-amber-300'
                  : 'border-zinc-800 bg-zinc-900 text-zinc-400 hover:text-white'
              }`}
              title="Cài đặt giọng lồng tiếng"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setCinemaFullscreen(true)}
              className="rounded-lg border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-400 hover:text-white"
              title="Toàn màn hình / Chia đôi màn hình"
            >
              <Maximize2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-zinc-800/90 bg-black">
          <canvas
            ref={previewCanvasRef}
            width={860}
            height={320}
            className="block w-full h-auto"
          />
        </div>

        {currentCue?.latencyMs !== undefined && (
          <div className="mt-2 flex items-center justify-between text-[10px] text-zinc-500">
            <span>Nguồn dịch: {currentCue.engineLabel || 'Miễn phí'}</span>
            <span>Độ trễ: {currentCue.latencyMs}ms</span>
          </div>
        )}

        {status.error && (
          <div className="mt-2.5 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {status.error}
          </div>
        )}
        {pipState.error && (
          <div className="mt-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            {pipState.error}
          </div>
        )}
      </div>

      {/* Main Action Buttons */}
      <div className="space-y-2">
        {!status.isListening ? (
          sourceMode === 'youtube-in-app' ? (
            <button
              type="button"
              onClick={() => void handleStartYouTubeDubbing()}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-500 px-4 py-3.5 text-sm font-extrabold text-black shadow-lg shadow-amber-500/20 active:scale-[0.98]"
            >
              <Mic className="h-5 w-5" />
              <span>Bắt đầu Dịch &amp; Lồng Tiếng YouTube</span>
            </button>
          ) : sourceMode === 'screen-overlay' ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => {
                  attachLocalVideoForDucking(null);
                  setDuckCallback(undefined);
                  void startDubbing({ openPipImmediately: false });
                }}
                className="flex items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-500 px-4 py-3.5 text-sm font-extrabold text-black shadow-lg shadow-amber-500/20 active:scale-[0.98]"
              >
                <Mic className="h-5 w-5" />
                <span>Nghe tại chỗ (Để YouTube nổi PiP)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  attachLocalVideoForDucking(null);
                  setDuckCallback(undefined);
                  void startDubbing({ openPipImmediately: true });
                }}
                className="flex items-center justify-center gap-2 rounded-2xl bg-blue-600 px-4 py-3.5 text-sm font-bold text-white shadow-lg shadow-blue-600/20 active:scale-[0.98]"
              >
                <PictureInPicture2 className="h-5 w-5" />
                <span>Bật Khung Phụ Đề Nổi PiP</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={!localVideoUrl}
              onClick={() => void handleStartLocalVideo()}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-500 px-4 py-3.5 text-sm font-extrabold text-black disabled:opacity-40"
            >
              <Play className="h-5 w-5" />
              <span>Phát phim &amp; Thuyết minh tự động</span>
            </button>
          )
        ) : (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void togglePip()}
              className={`flex items-center justify-center gap-2 rounded-2xl border px-4 py-3.5 text-sm font-bold transition ${
                pipState.active
                  ? 'border-amber-400/60 bg-amber-400/15 text-amber-300'
                  : 'border-zinc-700 bg-zinc-900 text-white'
              }`}
            >
              <PictureInPicture2 className="h-4 w-4" />
              <span>{pipState.active ? 'Đang nổi PiP' : 'Bật nổi PiP'}</span>
            </button>
            <button
              type="button"
              onClick={stopDubbing}
              className="flex items-center justify-center gap-2 rounded-2xl bg-red-600 px-4 py-3.5 text-sm font-bold text-white"
            >
              <Square className="h-4 w-4 fill-current" />
              <span>Dừng lồng tiếng</span>
            </button>
          </div>
        )}

        {/* Quick Chips Row */}
        <div className="grid grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => updateSettings({ dubbingEnabled: !settings.dubbingEnabled })}
            className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-[11px] font-semibold transition ${
              settings.dubbingEnabled
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                : 'border-zinc-800 bg-zinc-900 text-zinc-400'
            }`}
          >
            {settings.dubbingEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            <span>{settings.dubbingEnabled ? 'Đọc: BẬT' : 'Đọc: TẮT'}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              updateSettings({
                audioMode:
                  settings.audioMode === 'speaker-echo-guard'
                    ? 'earphone-continuous'
                    : 'speaker-echo-guard',
              })
            }
            className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-[11px] font-semibold transition ${
              settings.audioMode === 'earphone-continuous'
                ? 'border-blue-500/40 bg-blue-500/10 text-blue-300'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300'
            }`}
          >
            {settings.audioMode === 'earphone-continuous' ? (
              <Headphones className="h-3.5 w-3.5" />
            ) : (
              <MicOff className="h-3.5 w-3.5" />
            )}
            <span>
              {settings.audioMode === 'earphone-continuous' ? 'Tai nghe' : 'Chống vọng'}
            </span>
          </button>

          <button
            type="button"
            onClick={toggleDemo}
            className={`flex items-center justify-center gap-1.5 rounded-xl border px-2 py-2.5 text-[11px] font-semibold transition ${
              demoRunning
                ? 'border-amber-400/60 bg-amber-400/20 text-amber-300'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:border-amber-400/40'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{demoRunning ? 'Dừng thử' : 'Thử phim'}</span>
          </button>
        </div>
      </div>

      {/* Advanced Settings Panel */}
      {showAdvanced && (
        <div className="space-y-3.5 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-300">
            Tùy chỉnh Giọng Lồng Tiếng &amp; AI
          </h3>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">
                Nhận diện thoại (STT)
              </label>
              <select
                value={settings.sttEngine}
                onChange={(e) =>
                  updateSettings({
                    sttEngine: e.target.value as typeof settings.sttEngine,
                  })
                }
                className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-white"
              >
                <option value="web-speech">Web Speech (Miễn phí)</option>
                <option value="groq-whisper">Groq Whisper (Bắt buộc để vừa phát phim vừa nghe trên iPhone!)</option>
                <option value="openai-whisper">OpenAI Whisper</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">
                Model dịch thoại
              </label>
              <select
                value={settings.provider}
                onChange={(e) =>
                  updateSettings({
                    provider: e.target.value as typeof settings.provider,
                  })
                }
                className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-white"
              >
                <option value="free-auto">Tự động (Miễn phí Unlimited)</option>
                <option value="gemini">Gemini 2.0 Flash (cần Key)</option>
                <option value="groq">Groq Llama 3.3 (cần Key)</option>
                <option value="openai">OpenAI GPT-4o-mini (cần Key)</option>
                <option value="offline">Ngoại tuyến (Offline)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">
              Giọng đọc trên điện thoại
            </label>
            <select
              value={settings.voiceURI}
              onChange={(e) => updateSettings({ voiceURI: e.target.value })}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-2.5 py-2 text-xs text-white"
            >
              <option value="">Tự động chọn giọng Việt hay nhất</option>
              {voices.map((v) => (
                <option key={v.voiceURI} value={v.voiceURI}>
                  {v.name} ({v.lang})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
                <span>Tốc độ đọc</span>
                <strong className="text-white">{settings.speechRate.toFixed(2)}x</strong>
              </div>
              <input
                type="range"
                min={0.8}
                max={1.6}
                step={0.05}
                value={settings.speechRate}
                onChange={(e) =>
                  updateSettings({ speechRate: parseFloat(e.target.value) })
                }
                className="w-full accent-amber-400"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-[11px] text-zinc-400">
                <span>Giảm tiếng gốc</span>
                <strong className="text-white">
                  {Math.round(settings.duckingVolume * 100)}%
                </strong>
              </div>
              <input
                type="range"
                min={0.05}
                max={0.5}
                step={0.05}
                value={settings.duckingVolume}
                onChange={(e) =>
                  updateSettings({ duckingVolume: parseFloat(e.target.value) })
                }
                className="w-full accent-amber-400"
              />
            </div>
          </div>

          <div className="space-y-2 text-xs text-zinc-300">
            <label className="flex items-center justify-between">
              <span>Tự tăng tốc đọc đuổi kịp nhịp phim</span>
              <input
                type="checkbox"
                checked={settings.autoCatchUpSpeed}
                onChange={(e) =>
                  updateSettings({ autoCatchUpSpeed: e.target.checked })
                }
                className="h-4 w-4 accent-amber-400"
              />
            </label>
            <label className="flex items-center justify-between">
              <span>Ngắt câu cũ ngay khi có câu thoại mới</span>
              <input
                type="checkbox"
                checked={settings.interruptOldLine}
                onChange={(e) =>
                  updateSettings({ interruptOldLine: e.target.checked })
                }
                className="h-4 w-4 accent-amber-400"
              />
            </label>
            <label className="flex items-center justify-between">
              <span>Hiện thêm dòng phụ đề gốc trong khung</span>
              <input
                type="checkbox"
                checked={settings.showOriginalInPip}
                onChange={(e) =>
                  updateSettings({ showOriginalInPip: e.target.checked })
                }
                className="h-4 w-4 accent-amber-400"
              />
            </label>
            {credentials.openaiApiKey && (
              <label className="flex items-center justify-between">
                <span>Dùng giọng AI OpenAI TTS (Web Audio không dừng phim)</span>
                <input
                  type="checkbox"
                  checked={settings.useOpenAiTts}
                  onChange={(e) =>
                    updateSettings({ useOpenAiTts: e.target.checked })
                  }
                  className="h-4 w-4 accent-amber-400"
                />
              </label>
            )}
          </div>
        </div>
      )}

      {/* iPhone Groq Whisper 1-Tap Setup Card */}
      {!credentials.groqApiKey ? (
        <div className="space-y-2.5 rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs">
          <div className="font-bold text-amber-300">
            ⚡ Dán Groq Key 1 lần để vừa phát video vừa dịch trên iPhone
          </div>
          <p className="text-zinc-300 leading-relaxed">
            Trên iPhone, Web Speech sẽ tự dừng loa khi video phát. Dán Groq Key miễn phí tại{' '}
            <a
              href="https://console.groq.com/keys"
              target="_blank"
              rel="noreferrer"
              className="font-bold text-amber-300 underline"
            >
              console.groq.com/keys
            </a>{' '}
            để bật <strong>Groq Whisper</strong> — video chạy liên tục không bị đứng!
          </p>
          {onSaveGroqKey && (
            <div className="flex gap-1.5">
              <input
                type="password"
                value={quickGroqInput}
                onChange={(e) => setQuickGroqInput(e.target.value)}
                placeholder="Dán gsk_... vào đây"
                className="min-w-0 flex-1 rounded-xl border border-amber-500/40 bg-black/80 px-3 py-2 text-xs text-white placeholder-zinc-500 outline-none focus:border-amber-400"
              />
              <button
                type="button"
                onClick={() => void handlePasteGroqKey()}
                className="shrink-0 rounded-xl border border-amber-500/40 bg-zinc-900 px-2.5 py-2 text-xs font-bold text-amber-300"
              >
                📋 Dán
              </button>
              <button
                type="button"
                disabled={!quickGroqInput.trim()}
                onClick={() => {
                  onSaveGroqKey(quickGroqInput.trim());
                  setQuickGroqInput('');
                }}
                className="shrink-0 rounded-xl bg-amber-400 px-3 py-2 text-xs font-extrabold text-black disabled:opacity-40"
              >
                Bật
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex items-center justify-between rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300">
          <span className="font-semibold">
            ✓ Đã bật Groq Whisper (Chống đứng video trên iPhone sẵn sàng!)
          </span>
        </div>
      )}

      {/* Mobile Guide */}
      <div className="space-y-1.5 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-3.5 text-xs text-zinc-400">
        <div className="flex items-center gap-1.5 font-bold text-zinc-200">
          <Smartphone className="h-4 w-4 text-amber-400" />
          <span>Thứ tự bấm chuẩn để iPhone không bị dừng video</span>
        </div>
        <p>
          1. Dán <strong>Groq Key</strong> ở khung vàng (làm 1 lần duy nhất).
        </p>
        <p>
          2. Dán link YouTube (hoặc chọn <strong>File phim</strong>) → bấm{' '}
          <strong className="text-amber-300">Bắt đầu Dịch &amp; Lồng Tiếng</strong> (máy mở luồng thu trước rồi tự phát video để iOS không dừng!).
        </p>
      </div>

      {/* History */}
      {history.length > 0 && (
        <div className="space-y-2 rounded-2xl border border-zinc-800 bg-zinc-900/50 p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-zinc-300">
              Thoại vừa lồng tiếng ({history.length}) — chạm để đọc lại
            </span>
            <button
              type="button"
              onClick={clearHistory}
              className="flex items-center gap-1 text-[11px] text-zinc-400 hover:text-red-400"
            >
              <Trash2 className="h-3.5 w-3.5" />
              <span>Xóa</span>
            </button>
          </div>
          <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
            {history.map((cue) => (
              <button
                key={cue.id}
                type="button"
                onClick={() => replayCue(cue)}
                className="w-full rounded-xl border border-zinc-800 bg-black/70 p-2.5 text-left transition hover:border-amber-400/50"
              >
                <p className="text-xs font-bold text-yellow-300">{cue.translated}</p>
                <p className="mt-0.5 text-[11px] text-zinc-400">{cue.original}</p>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Fullscreen / Split-Screen Cinema Bar */}
      {cinemaFullscreen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-between bg-black p-5">
          <div className="flex items-center justify-between">
            <span className="flex items-center gap-2 text-xs font-bold text-amber-300">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  status.isListening ? 'animate-pulse bg-emerald-400' : 'bg-zinc-600'
                }`}
              />
              Thanh Phụ Đề &amp; Lồng Tiếng Phim
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void togglePip()}
                className="rounded-xl border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-bold text-white"
              >
                {pipState.active ? 'Tắt PiP' : 'Nổi PiP'}
              </button>
              <button
                type="button"
                onClick={() => setCinemaFullscreen(false)}
                className="rounded-xl bg-zinc-800 p-2 text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="my-auto px-2 text-center">
            {settings.showOriginalInPip && currentCue?.original && (
              <p className="mb-3 text-base text-zinc-400 sm:text-lg">
                {currentCue.original}
              </p>
            )}
            <p className="text-2xl font-extrabold leading-snug text-yellow-300 sm:text-4xl">
              {currentCue?.translated || 'Đang lắng nghe thoại phim...'}
            </p>
          </div>

          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() =>
                status.isListening
                  ? stopDubbing()
                  : void startDubbing({ openPipImmediately: false })
              }
              className={`rounded-2xl px-6 py-3 text-sm font-extrabold ${
                status.isListening ? 'bg-red-600 text-white' : 'bg-amber-400 text-black'
              }`}
            >
              {status.isListening ? 'Dừng' : 'Bắt đầu nghe'}
            </button>
            <button
              type="button"
              onClick={() =>
                updateSettings({ dubbingEnabled: !settings.dubbingEnabled })
              }
              className="rounded-2xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm font-bold text-white"
            >
              {settings.dubbingEnabled ? '🔊 Lồng tiếng BẬT' : '🔇 Chỉ phụ đề'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
