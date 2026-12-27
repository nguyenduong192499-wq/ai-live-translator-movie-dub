'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  ClipboardPaste,
  ExternalLink,
  Film,
  Globe,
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

type ParsedMediaLink =
  | { kind: 'youtube'; videoId: string; originalUrl: string }
  | { kind: 'direct-video'; url: string; originalUrl: string }
  | { kind: 'embed-iframe'; embedUrl: string; originalUrl: string; label: string }
  | { kind: 'webpage'; url: string; originalUrl: string };

function extractFirstUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Match explicit http(s) URL inside shared text
  const urlMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch?.[0]) return urlMatch[0];

  // Match bare domain like "youtube.com/..." or "phimhay.net/..."
  if (/^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+(\/[^\s]*)?$/.test(trimmed)) {
    return `https://${trimmed}`;
  }

  return null;
}

function parseMediaLink(raw: string): ParsedMediaLink | null {
  const text = raw.trim();
  if (!text) return null;

  // Direct 11-char YouTube ID
  if (/^[a-zA-Z0-9_-]{11}$/.test(text)) {
    return {
      kind: 'youtube',
      videoId: text,
      originalUrl: `https://youtu.be/${text}`,
    };
  }

  const urlStr = extractFirstUrl(text);
  if (!urlStr) return null;

  // 1. YouTube
  const ytPatterns = [
    /(?:youtube\.com\/watch\?(?:[^&\s]+&)*v=)([a-zA-Z0-9_-]{11})/,
    /(?:youtu\.be\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/embed\/)([a-zA-Z0-9_-]{11})/,
    /(?:youtube\.com\/live\/)([a-zA-Z0-9_-]{11})/,
  ];
  for (const re of ytPatterns) {
    const m = urlStr.match(re);
    if (m?.[1]) {
      return { kind: 'youtube', videoId: m[1], originalUrl: urlStr };
    }
  }

  // 2. Direct video / HLS (.mp4, .webm, .mov, .m4v, .m3u8)
  if (/\.(mp4|webm|mov|m4v|m3u8)(\?.*)?$/i.test(urlStr)) {
    return { kind: 'direct-video', url: urlStr, originalUrl: urlStr };
  }

  // 3. Vimeo
  const vimeoMatch = urlStr.match(/vimeo\.com\/(?:video\/)?(\d+)/i);
  if (vimeoMatch?.[1]) {
    return {
      kind: 'embed-iframe',
      embedUrl: `https://player.vimeo.com/video/${vimeoMatch[1]}`,
      originalUrl: urlStr,
      label: 'Vimeo',
    };
  }

  // 4. Dailymotion
  const dmMatch = urlStr.match(/(?:dailymotion\.com\/video\/|dai\.ly\/)([a-zA-Z0-9]+)/i);
  if (dmMatch?.[1]) {
    return {
      kind: 'embed-iframe',
      embedUrl: `https://www.dailymotion.com/embed/video/${dmMatch[1]}`,
      originalUrl: urlStr,
      label: 'Dailymotion',
    };
  }

  // 5. Bilibili
  const biliMatch = urlStr.match(/bilibili\.com\/video\/(BV[a-zA-Z0-9]+)/i);
  if (biliMatch?.[1]) {
    return {
      kind: 'embed-iframe',
      embedUrl: `https://player.bilibili.com/player.html?bvid=${biliMatch[1]}&high_quality=1&danmaku=0`,
      originalUrl: urlStr,
      label: 'Bilibili',
    };
  }

  // 6. Google Drive video
  const driveMatch = urlStr.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
  if (driveMatch?.[1]) {
    return {
      kind: 'embed-iframe',
      embedUrl: `https://drive.google.com/file/d/${driveMatch[1]}/preview`,
      originalUrl: urlStr,
      label: 'Google Drive',
    };
  }

  // 7. Generic web movie link (any http/https website)
  return {
    kind: 'webpage',
    url: urlStr,
    originalUrl: urlStr,
  };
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
  const [webUrlInput, setWebUrlInput] = useState('');
  const [parsedLink, setParsedLink] = useState<ParsedMediaLink | null>(null);
  const [webUrlError, setWebUrlError] = useState<string | null>(null);
  const [tallWebFrame, setTallWebFrame] = useState(false);

  const webInputRef = useRef<HTMLInputElement | null>(null);
  const directVideoRef = useRef<HTMLVideoElement | null>(null);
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

  // Mount & manage YouTube IFrame Player API when parsedLink is YouTube
  const activeYtId = parsedLink?.kind === 'youtube' ? parsedLink.videoId : null;

  useEffect(() => {
    if (sourceMode !== 'youtube-in-app' || !activeYtId || !ytContainerRef.current) {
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
        videoId: activeYtId,
        width: '100%',
        height: '100%',
        playerVars: {
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
        },
        events: {
          onStateChange: (ev) => {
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
  }, [sourceMode, activeYtId]);

  const handleLoadWebUrl = (rawValue: string) => {
    setWebUrlInput(rawValue);
    if (!rawValue.trim()) {
      setParsedLink(null);
      setWebUrlError(null);
      return;
    }
    const parsed = parseMediaLink(rawValue);
    if (parsed) {
      setParsedLink(parsed);
      setWebUrlError(null);
      setTallWebFrame(parsed.kind === 'webpage');
    } else {
      setParsedLink(null);
      setWebUrlError('Link chưa hợp lệ. Hãy nhập đầy đủ link bắt đầu bằng https:// hoặc tên miền (VD: phimmoi.net/...)');
    }
  };

  const handlePasteWebUrl = async () => {
    setWebUrlError(null);
    try {
      if (navigator.clipboard?.readText) {
        const clip = await navigator.clipboard.readText();
        if (clip && clip.trim()) {
          handleLoadWebUrl(clip);
          return;
        }
      }
    } catch {
      // iOS Safari may block programmatic clipboard read; focus input so native Paste pops up
    }
    webInputRef.current?.focus();
    webInputRef.current?.select();
    setWebUrlError('Chạm vào ô nhập phía trên rồi chọn "Dán" (Paste) từ bàn phím iPhone.');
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

  const handleStartWebMediaDubbing = async () => {
    if (parsedLink?.kind === 'youtube') {
      attachLocalVideoForDucking(null);
      setDuckCallback((ducked, targetVol) => {
        try {
          ytPlayerRef.current?.setVolume(ducked ? Math.round(targetVol * 100) : 100);
        } catch {
          // Ignore
        }
      });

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
      return;
    }

    if (parsedLink?.kind === 'direct-video' && directVideoRef.current) {
      attachLocalVideoForDucking(directVideoRef.current);
      setDuckCallback(undefined);
      await startDubbing({ openPipImmediately: false });
      try {
        await directVideoRef.current.play();
      } catch {
        // User can tap play directly
      }
      return;
    }

    // Generic web movie iframe / embed
    attachLocalVideoForDucking(null);
    setDuckCallback(undefined);
    await startDubbing({ openPipImmediately: false });
  };

  const handleOpenExternalWithPip = async () => {
    if (!parsedLink) return;
    attachLocalVideoForDucking(null);
    setDuckCallback(undefined);
    await startDubbing({ openPipImmediately: true });
    window.open(parsedLink.originalUrl, '_blank', 'noopener,noreferrer');
  };

  const handleSelectLocalVideo = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (localVideoUrl) URL.revokeObjectURL(localVideoUrl);
    setLocalVideoUrl(URL.createObjectURL(file));
    setLocalVideoName(file.name);
  };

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
      gainNode.connect(ctx.destination);
      source.connect(streamDest);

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

    await startDubbing({ openPipImmediately: false, externalStream });

    try {
      await videoEl.play();
    } catch {
      // User can tap play directly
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
          <Globe className="h-3.5 w-3.5 shrink-0" />
          <span>Link Web/YT</span>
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

      {/* MODE 1: Universal Web / YouTube / Direct Video Player */}
      {sourceMode === 'youtube-in-app' && (
        <div className="space-y-2.5 rounded-2xl border border-zinc-800 bg-zinc-900/70 p-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold text-amber-300">
              Dán mọi link web phim, YouTube, Bilibili, MP4/M3U8
            </span>
          </div>

          <div className="flex gap-1.5">
            <div className="relative flex-1 min-w-0">
              <input
                ref={webInputRef}
                type="url"
                inputMode="url"
                value={webUrlInput}
                onChange={(e) => handleLoadWebUrl(e.target.value)}
                onPaste={(e) => {
                  const pasted = e.clipboardData?.getData('text');
                  if (pasted) {
                    e.preventDefault();
                    handleLoadWebUrl(pasted);
                  }
                }}
                placeholder="Dán link web phim hoặc YouTube vào đây..."
                className="w-full rounded-xl border border-zinc-700 bg-zinc-950 py-2 pl-3 pr-8 text-xs text-white placeholder-zinc-500 outline-none focus:border-amber-400"
              />
              {webUrlInput && (
                <button
                  type="button"
                  onClick={() => handleLoadWebUrl('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-0.5 text-zinc-400 hover:text-white"
                  aria-label="Xóa link"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => void handlePasteWebUrl()}
              className="flex shrink-0 items-center gap-1 rounded-xl bg-zinc-800 px-3 py-2 text-xs font-bold text-white hover:bg-zinc-700"
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              <span>Dán</span>
            </button>
          </div>

          {webUrlError && (
            <p className="text-[11px] text-amber-300">{webUrlError}</p>
          )}

          {/* Render matched player */}
          {parsedLink?.kind === 'youtube' && (
            <div
              ref={ytContainerRef}
              className="relative aspect-video w-full overflow-hidden rounded-xl bg-black border border-zinc-800 [&>iframe]:h-full [&>iframe]:w-full"
            />
          )}

          {parsedLink?.kind === 'direct-video' && (
            <div className="relative overflow-hidden rounded-xl bg-black border border-zinc-800">
              <video
                ref={directVideoRef}
                src={parsedLink.url}
                controls
                playsInline
                className="max-h-64 w-full object-contain"
              />
            </div>
          )}

          {parsedLink?.kind === 'embed-iframe' && (
            <div className="space-y-1.5">
              <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-black border border-zinc-800">
                <iframe
                  src={parsedLink.embedUrl}
                  title={parsedLink.label}
                  allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                  allowFullScreen
                  className="h-full w-full"
                />
              </div>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleOpenExternalWithPip()}
                  className="flex items-center gap-1 text-[11px] text-amber-300 hover:underline"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>Mở {parsedLink.label} ngoài tab mới + Nổi PiP</span>
                </button>
              </div>
            </div>
          )}

          {parsedLink?.kind === 'webpage' && (
            <div className="space-y-2">
              <div
                className={`relative w-full overflow-hidden rounded-xl bg-white border border-zinc-700 transition-all ${
                  tallWebFrame ? 'h-[360px]' : 'aspect-video'
                }`}
              >
                <iframe
                  src={parsedLink.url}
                  title="Web Movie Player"
                  allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                  allowFullScreen
                  referrerPolicy="no-referrer"
                  className="h-full w-full"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <button
                  type="button"
                  onClick={() => setTallWebFrame((v) => !v)}
                  className="rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1 font-semibold text-zinc-200"
                >
                  {tallWebFrame ? 'Thu gọn khung web' : 'Mở rộng khung web'}
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenExternalWithPip()}
                  className="flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 font-semibold text-amber-300"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>Web chặn khung? Mở tab mới + Nổi PiP</span>
                </button>
              </div>
            </div>
          )}

          {!parsedLink && (
            <p className="text-[11px] text-zinc-400 leading-relaxed">
              Dán link bất kỳ (YouTube, web phim, Bilibili, Vimeo, Google Drive, link{' '}
              <code>.mp4/.m3u8</code>). Nếu một số trang web chặn hiển thị trong khung nhỏ, hãy bấm nút{' '}
              <strong className="text-amber-300">Mở tab mới + Nổi PiP</strong> để phụ đề nổi đè lên trang web đó!
            </p>
          )}
        </div>
      )}

      {/* MODE 3: Local Video Ducking Mode */}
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
              onClick={() => void handleStartWebMediaDubbing()}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-amber-400 to-orange-500 px-4 py-3.5 text-sm font-extrabold text-black shadow-lg shadow-amber-500/20 active:scale-[0.98]"
            >
              <Mic className="h-5 w-5" />
              <span>Bắt đầu Dịch &amp; Lồng Tiếng</span>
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
                <option value="groq-whisper">Groq Whisper (Khuyên dùng cho iPhone &amp; phim có nhạc nền)</option>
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
                <option value="groq">Groq Llama 3.1 Instant (Siêu nhanh)</option>
                <option value="gemini">Gemini 2.0 Flash (cần Key)</option>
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
            Lấy miễn phí tại{' '}
            <a
              href="https://console.groq.com/keys"
              target="_blank"
              rel="noreferrer"
              className="font-bold text-amber-300 underline"
            >
              console.groq.com/keys
            </a>{' '}
            rồi dán vào đây (mở bằng Safari thường để máy nhớ vĩnh viễn!).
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
            ✓ Đã bật Groq Whisper (Tự động đảo 2 model chống nghẽn!)
          </span>
        </div>
      )}

      {/* Mobile Guide */}
      <div className="space-y-1.5 rounded-2xl border border-zinc-800/80 bg-zinc-900/40 p-3.5 text-xs text-zinc-400">
        <div className="flex items-center gap-1.5 font-bold text-zinc-200">
          <Smartphone className="h-4 w-4 text-amber-400" />
          <span>Hướng dẫn nhanh</span>
        </div>
        <p>
          1. Dán link YouTube hoặc <strong>link trang web phim bất kỳ</strong> vào ô trên.
        </p>
        <p>
          2. Bấm <strong className="text-amber-300">Bắt đầu Dịch &amp; Lồng Tiếng</strong> rồi bấm Play trên phim. Nếu web phim chặn khung nhúng, bấm <strong>Mở tab mới + Nổi PiP</strong>.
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
