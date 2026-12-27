'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { MovieDubbingEngine } from '@/lib/movieDubbingEngine';
import { MovieSpeechRecognizer } from '@/lib/movieSpeechRecognizer';
import { MovieTranslator } from '@/lib/movieTranslator';
import { PipSubtitleRenderer } from '@/lib/pipSubtitleRenderer';
import {
  DEFAULT_MOVIE_DUB_SETTINGS,
  LANGUAGES,
  type MovieDubSettings,
  type MovieDubStatus,
  type PipState,
  type ProviderCredentials,
  type SubtitleCue,
} from '@/types/translator';

const SETTINGS_STORAGE_KEY = 'ai_movie_dub_settings_v1';

const DEMO_MOVIE_LINES = [
  {
    original: 'Stay low! The guards are sweeping the rooftop.',
    translated: 'Cúi thấp xuống! Lính gác đang rà soát sân thượng.',
  },
  {
    original: 'We only have thirty seconds before the vault locks.',
    translated: 'Chúng ta chỉ còn ba mươi giây trước khi hầm khóa lại.',
  },
  {
    original: "Trust me, I've done this a hundred times before.",
    translated: 'Tin tôi đi, tôi làm việc này cả trăm lần rồi.',
  },
  {
    original: 'Watch out! Behind you!',
    translated: 'Cẩn thận! Phía sau anh kìa!',
  },
  {
    original: 'Move now! Go, go, go!',
    translated: 'Chạy ngay đi! Đi thôi, nhanh lên!',
  },
];

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

export function useMovieDubbing(credentials: ProviderCredentials) {
  const [settings, setSettings] = useState<MovieDubSettings>(DEFAULT_MOVIE_DUB_SETTINGS);
  const [hydrated, setHydrated] = useState(false);

  const [status, setStatus] = useState<MovieDubStatus>({
    isListening: false,
    isTranslating: false,
    isSpeaking: false,
    queueLength: 0,
    audioLevel: 0,
    echoMuted: false,
    error: null,
    wakeLockActive: false,
  });

  const [pipState, setPipState] = useState<PipState>({
    supported: false,
    active: false,
    mode: 'none',
    error: null,
  });

  const [currentCue, setCurrentCue] = useState<SubtitleCue | null>(null);
  const [history, setHistory] = useState<SubtitleCue[]>([]);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [demoRunning, setDemoRunning] = useState(false);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const credentialsRef = useRef(credentials);
  credentialsRef.current = credentials;

  const pipRendererRef = useRef<PipSubtitleRenderer | null>(null);
  const pipVideoNodeRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasNodeRef = useRef<HTMLCanvasElement | null>(null);
  const dubbingEngineRef = useRef<MovieDubbingEngine | null>(null);
  const recognizerRef = useRef<MovieSpeechRecognizer | null>(null);
  const translatorRef = useRef<MovieTranslator | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const demoTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const seqRef = useRef(0);

  if (typeof window !== 'undefined' && !translatorRef.current) {
    translatorRef.current = new MovieTranslator();
  }

  // Hydrate saved settings on client
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(SETTINGS_STORAGE_KEY);
      if (saved) {
        const parsed = { ...DEFAULT_MOVIE_DUB_SETTINGS, ...JSON.parse(saved) };
        setSettings(parsed);
        settingsRef.current = parsed;
      }
    } catch {
      // Ignore
    }
    setHydrated(true);
  }, []);

  const updateSettings = useCallback((partial: Partial<MovieDubSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...partial };
      settingsRef.current = next;
      try {
        window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore
      }
      dubbingEngineRef.current?.updateSettings(next, credentialsRef.current.openaiApiKey);
      recognizerRef.current?.updateConfig({
        engine: next.sttEngine,
        sourceLang: next.sourceLang,
        groqApiKey: credentialsRef.current.groqApiKey,
        openaiApiKey: credentialsRef.current.openaiApiKey,
      });
      pipRendererRef.current?.update({
        showOriginal: next.showOriginalInPip,
        dubbingEnabled: next.dubbingEnabled,
        fontSize: next.pipFontSize,
        sourceLabel:
          LANGUAGES.find((l) => l.code === next.sourceLang)?.flag ?? next.sourceLang,
      });
      return next;
    });
  }, []);

  // Load device TTS voices
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const loadVoices = () => {
      const prefix = settingsRef.current.targetLang.split('-')[0].toLowerCase();
      const all = window.speechSynthesis.getVoices();
      const matched = all.filter((v) => v.lang.toLowerCase().startsWith(prefix));
      setVoices(matched.length ? matched : all);
    };
    loadVoices();
    window.speechSynthesis.addEventListener?.('voiceschanged', loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener?.('voiceschanged', loadVoices);
    };
  }, [settings.targetLang]);

  // Initialize singletons
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const dubbing = new MovieDubbingEngine(settingsRef.current, {
      onSpeakingChange: (isSpeaking) => {
        const echoMuted =
          isSpeaking && settingsRef.current.audioMode === 'speaker-echo-guard';
        recognizerRef.current?.setEchoPaused(echoMuted);
        setStatus((prev) => ({ ...prev, isSpeaking, echoMuted }));
        pipRendererRef.current?.update({ isSpeaking });
      },
      onQueueChange: (queueLength) => {
        setStatus((prev) => ({ ...prev, queueLength }));
      },
      onError: (error) => {
        setStatus((prev) => ({ ...prev, error }));
      },
    });
    dubbing.updateSettings(settingsRef.current, credentialsRef.current.openaiApiKey);
    dubbingEngineRef.current = dubbing;

    const pip = new PipSubtitleRenderer((nextPip) => {
      setPipState(nextPip);
    });
    pip.update({
      showOriginal: settingsRef.current.showOriginalInPip,
      dubbingEnabled: settingsRef.current.dubbingEnabled,
      fontSize: settingsRef.current.pipFontSize,
      sourceLabel:
        LANGUAGES.find((l) => l.code === settingsRef.current.sourceLang)?.flag ?? '🇺🇸',
    });
    pipRendererRef.current = pip;

    // Attach DOM nodes that mounted prior to useEffect
    if (previewCanvasNodeRef.current) {
      pip.attachPreviewCanvas(previewCanvasNodeRef.current);
    }
    if (pipVideoNodeRef.current) {
      setPipState(pip.attachVideo(pipVideoNodeRef.current));
    }
    pip.startRenderLoop();

    return () => {
      if (demoTimerRef.current) clearInterval(demoTimerRef.current);
      recognizerRef.current?.stop();
      dubbing.stop();
      pip.destroy();
      void wakeLockRef.current?.release().catch(() => undefined);
    };
  }, []);

  // Sync credentials updates & auto-enable Groq Whisper when Groq key is added
  useEffect(() => {
    if (!hydrated) return;
    dubbingEngineRef.current?.updateSettings(settingsRef.current, credentials.openaiApiKey);
    if (credentials.groqApiKey.trim() && settingsRef.current.sttEngine === 'web-speech') {
      updateSettings({
        sttEngine: 'groq-whisper',
        provider: settingsRef.current.provider === 'free-auto' ? 'groq' : settingsRef.current.provider,
      });
    } else {
      recognizerRef.current?.updateConfig({
        groqApiKey: credentials.groqApiKey,
        openaiApiKey: credentials.openaiApiKey,
      });
    }
  }, [credentials, hydrated, updateSettings]);

  const pipVideoRef = useCallback((node: HTMLVideoElement | null) => {
    pipVideoNodeRef.current = node;
    if (node && pipRendererRef.current) {
      setPipState(pipRendererRef.current.attachVideo(node));
    }
  }, []);

  const previewCanvasRef = useCallback((node: HTMLCanvasElement | null) => {
    previewCanvasNodeRef.current = node;
    pipRendererRef.current?.attachPreviewCanvas(node);
  }, []);

  const acquireWakeLock = useCallback(async () => {
    try {
      const nav = navigator as unknown as {
        wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> };
      };
      if (nav.wakeLock) {
        wakeLockRef.current = await nav.wakeLock.request('screen');
        setStatus((prev) => ({ ...prev, wakeLockActive: true }));
      }
    } catch {
      // Optional
    }
  }, []);

  const releaseWakeLock = useCallback(async () => {
    try {
      await wakeLockRef.current?.release();
    } catch {
      // Ignore
    }
    wakeLockRef.current = null;
    setStatus((prev) => ({ ...prev, wakeLockActive: false }));
  }, []);

  const stopDemo = useCallback(() => {
    if (demoTimerRef.current) {
      clearInterval(demoTimerRef.current);
      demoTimerRef.current = null;
    }
    setDemoRunning(false);
  }, []);

  const translateAndDubLine = useCallback(async (sourceText: string) => {
    const clean = sourceText.trim();
    if (!clean || !translatorRef.current) return;

    if (
      settingsRef.current.audioMode === 'speaker-echo-guard' &&
      dubbingEngineRef.current?.isLikelyEcho(clean)
    ) {
      return;
    }

    const seq = ++seqRef.current;
    setStatus((prev) => ({ ...prev, isTranslating: true, error: null }));
    pipRendererRef.current?.update({ original: clean, isTranslating: true });

    try {
      const { translated, latencyMs, engineLabel } = await translatorRef.current.translate({
        text: clean,
        sourceLang: settingsRef.current.sourceLang,
        targetLang: settingsRef.current.targetLang,
        provider: settingsRef.current.provider,
        credentials: credentialsRef.current,
        tone: 'movie',
      });
      if (!translated) return;

      const cue: SubtitleCue = {
        id: `${Date.now()}-${seq}`,
        original: clean,
        translated,
        isFinal: true,
        timestamp: Date.now(),
        latencyMs,
        engineLabel,
      };
      setCurrentCue(cue);
      setHistory((prev) => [cue, ...prev].slice(0, 30));
      pipRendererRef.current?.update({
        original: clean,
        translated,
        isTranslating: false,
      });

      if (settingsRef.current.dubbingEnabled) {
        dubbingEngineRef.current?.enqueue(
          cue.id,
          translated,
          settingsRef.current.targetLang
        );
      }
    } catch (err) {
      setStatus((prev) => ({
        ...prev,
        error: err instanceof Error ? err.message : 'Lỗi dịch thoại phim.',
      }));
      pipRendererRef.current?.update({ isTranslating: false });
    } finally {
      if (seq === seqRef.current) {
        setStatus((prev) => ({ ...prev, isTranslating: false }));
      }
    }
  }, []);

  const startDubbing = useCallback(
    async (opts?: { openPipImmediately?: boolean; externalStream?: MediaStream | null }) => {
      stopDemo();
      dubbingEngineRef.current?.unlockOnUserGesture();

      if (opts?.openPipImmediately && pipRendererRef.current) {
        await pipRendererRef.current.openPip();
      }

      setStatus((prev) => ({ ...prev, error: null }));
      translatorRef.current?.resetContext();
      pipRendererRef.current?.startRenderLoop();
      pipRendererRef.current?.update({
        isListening: true,
        translated: 'Đang lắng nghe thoại phim...',
        original: '',
      });

      recognizerRef.current?.stop();

      const recognizer = new MovieSpeechRecognizer(
        {
          engine: settingsRef.current.sttEngine,
          sourceLang: settingsRef.current.sourceLang,
          groqApiKey: credentialsRef.current.groqApiKey,
          openaiApiKey: credentialsRef.current.openaiApiKey,
          externalStream: opts?.externalStream ?? null,
        },
        {
          onInterim: (interim) => {
            pipRendererRef.current?.update({ original: interim });
            setCurrentCue((prev) => ({
              id: prev?.id ?? 'interim',
              original: interim,
              translated: prev?.translated ?? 'Đang nghe thoại...',
              isFinal: false,
              timestamp: Date.now(),
            }));
          },
          onFinal: (finalText) => {
            void translateAndDubLine(finalText);
          },
          onAudioLevel: (audioLevel) => {
            setStatus((prev) => ({ ...prev, audioLevel }));
            pipRendererRef.current?.update({ audioLevel });
          },
          onStatusHint: (hint) => {
            if (hint) {
              setStatus((prev) => ({ ...prev, error: hint }));
              // Only display inside PiP canvas if it's an iOS Web Speech background block
              if (hint.includes('Web Speech')) {
                pipRendererRef.current?.update({ translated: hint });
              }
            } else {
              setStatus((prev) => ({ ...prev, error: null }));
            }
          },
          onListeningChange: (isListening) => {
            setStatus((prev) => ({ ...prev, isListening }));
            pipRendererRef.current?.update({ isListening });
          },
          onError: (error) => {
            setStatus((prev) => ({ ...prev, error }));
          },
        }
      );

      recognizerRef.current = recognizer;
      const started = await recognizer.start();
      if (started) void acquireWakeLock();
      return started;
    },
    [acquireWakeLock, stopDemo, translateAndDubLine]
  );

  const stopDubbing = useCallback(() => {
    stopDemo();
    recognizerRef.current?.stop();
    dubbingEngineRef.current?.stop();
    setStatus((prev) => ({
      ...prev,
      isListening: false,
      isSpeaking: false,
      isTranslating: false,
      echoMuted: false,
      audioLevel: 0,
      queueLength: 0,
    }));
    pipRendererRef.current?.update({
      isListening: false,
      isSpeaking: false,
      isTranslating: false,
      audioLevel: 0,
    });
    void releaseWakeLock();
  }, [releaseWakeLock, stopDemo]);

  const toggleDemo = useCallback(() => {
    if (demoRunning) {
      stopDubbing();
      return;
    }
    recognizerRef.current?.stop();
    dubbingEngineRef.current?.unlockOnUserGesture();
    setDemoRunning(true);
    setStatus((prev) => ({ ...prev, isListening: true, error: null }));
    pipRendererRef.current?.startRenderLoop();

    let idx = 0;
    const playLine = () => {
      const sample = DEMO_MOVIE_LINES[idx % DEMO_MOVIE_LINES.length];
      const cue: SubtitleCue = {
        id: `demo-${Date.now()}-${idx}`,
        original: sample.original,
        translated: sample.translated,
        isFinal: true,
        timestamp: Date.now(),
        latencyMs: 95,
        engineLabel: 'Phim mẫu',
      };
      setCurrentCue(cue);
      setHistory((prev) => [cue, ...prev].slice(0, 30));
      pipRendererRef.current?.update({
        original: sample.original,
        translated: sample.translated,
        isListening: true,
      });
      if (settingsRef.current.dubbingEnabled) {
        dubbingEngineRef.current?.enqueue(
          cue.id,
          sample.translated,
          settingsRef.current.targetLang
        );
      }
      idx++;
    };

    playLine();
    demoTimerRef.current = setInterval(playLine, 4200);
  }, [demoRunning, stopDubbing]);

  const togglePip = useCallback(async () => {
    if (!pipRendererRef.current) return false;
    if (pipState.active) {
      await pipRendererRef.current.closePip();
      return false;
    }
    return pipRendererRef.current.openPip();
  }, [pipState.active]);

  const replayCue = useCallback((cue: SubtitleCue) => {
    dubbingEngineRef.current?.unlockOnUserGesture();
    setCurrentCue(cue);
    pipRendererRef.current?.update({
      original: cue.original,
      translated: cue.translated,
    });
    dubbingEngineRef.current?.enqueue(
      `replay-${Date.now()}`,
      cue.translated,
      settingsRef.current.targetLang
    );
  }, []);

  const attachLocalVideoForDucking = useCallback((video: HTMLVideoElement | null) => {
    dubbingEngineRef.current?.attachDuckingVideo(video);
  }, []);

  const setDuckCallback = useCallback(
    (cb?: (ducked: boolean, targetVolume: number) => void) => {
      dubbingEngineRef.current?.setDuckCallback(cb);
    },
    []
  );

  const clearHistory = useCallback(() => {
    setHistory([]);
    setCurrentCue(null);
    translatorRef.current?.resetContext();
    pipRendererRef.current?.update({
      original: '',
      translated: 'Đã xóa lịch sử thoại. Đang chờ câu mới...',
    });
  }, []);

  return {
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
  };
}
