import { LANGUAGES, type SttEngine } from '@/types/translator';

export interface SpeechRecognizerCallbacks {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onAudioLevel?: (level: number) => void;
  onError?: (message: string) => void;
  onStatusHint?: (hint: string | null) => void;
  onListeningChange?: (listening: boolean) => void;
}

export interface SpeechRecognizerConfig {
  engine: SttEngine;
  sourceLang: string;
  groqApiKey?: string;
  openaiApiKey?: string;
  externalStream?: MediaStream | null;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onend: (() => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function isIosDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  );
}

/**
 * Dual Speech-to-Text recognizer tuned for iPhone (iOS Safari) & Android Chrome:
 *
 * 1. Web Speech API:
 *    - NEVER opens a concurrent getUserMedia() stream (which starves webkitSpeechRecognition on iOS).
 *    - Detects when iOS Safari moves to background (e.g. user switched to YouTube app) where iOS
 *      suspends Web Speech, and emits a clear actionable hint to use free Groq Whisper instead.
 *
 * 2. Groq / OpenAI Whisper Chunked VAD (Recommended for iPhone background PiP over YouTube!):
 *    - Uses getUserMedia with echoCancellation: false & noiseSuppression: false so iOS does NOT
 *      erase the phone's own YouTube/Netflix speaker audio!
 *    - Stays alive in background on iPhone while PiP is active (orange mic indicator in Dynamic Island).
 *    - Sensitive VAD threshold + 3.2s segment window for crisp low-latency movie dialogue.
 */
export class MovieSpeechRecognizer {
  private callbacks: SpeechRecognizerCallbacks;
  private config: SpeechRecognizerConfig;

  private isRunning = false;
  private isPausedForEcho = false;

  // Web Speech state
  private recognition: SpeechRecognitionLike | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceCommitTimer: ReturnType<typeof setTimeout> | null = null;
  private iosBgWarnTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingInterim = '';
  private lastCommittedText = '';
  private lastSpeechResultAt = 0;

  // Whisper MediaRecorder VAD state
  private mediaStream: MediaStream | null = null;
  private ownsMediaStream = false;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private meterTimer: ReturnType<typeof setInterval> | null = null;
  private recorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private speechDetectedInChunk = false;
  private peakRmsInChunk = 0;
  private silenceFrames = 0;
  private totalFramesInChunk = 0;
  private echoFramesInChunk = 0;
  private chunkStartedAt = 0;
  private isWhisperActive = false;
  private lastWhisperSentAt = 0;
  private preferFallbackWhisperUntil = 0;
  private groqCooldownUntil = 0;
  private silentChunkStreak = 0;

  constructor(config: SpeechRecognizerConfig, callbacks: SpeechRecognizerCallbacks) {
    this.config = { ...config };
    this.callbacks = callbacks;
  }

  public updateConfig(config: Partial<SpeechRecognizerConfig>): void {
    this.config = { ...this.config, ...config };
    if (this.recognition && config.sourceLang) {
      this.recognition.lang = config.sourceLang;
    }
  }

  public setEchoPaused(paused: boolean): void {
    this.isPausedForEcho = paused;
    if (paused) {
      this.clearSilenceCommitTimer();
      this.pendingInterim = '';
    }
  }

  public async start(): Promise<boolean> {
    if (this.isRunning) return true;
    this.isRunning = true;
    this.isPausedForEcho = false;
    this.lastCommittedText = '';
    this.pendingInterim = '';
    this.lastSpeechResultAt = Date.now();
    this.callbacks.onStatusHint?.(null);

    const useWhisper =
      (this.config.engine === 'groq-whisper' && Boolean(this.config.groqApiKey?.trim())) ||
      (this.config.engine === 'openai-whisper' && Boolean(this.config.openaiApiKey?.trim())) ||
      Boolean(this.config.externalStream);

    this.isWhisperActive = useWhisper;

    try {
      if (useWhisper) {
        await this.startWhisperMode();
      } else {
        if (this.config.engine === 'groq-whisper' && !this.config.groqApiKey?.trim()) {
          this.callbacks.onError?.(
            'Chưa có Groq API Key. Đang tạm chạy Web Speech (nhập Groq Key miễn phí trong Cài Đặt để dịch chạy nền trên YouTube iPhone).'
          );
        }
        await this.startWebSpeechMode();
      }
      this.callbacks.onListeningChange?.(true);
      return true;
    } catch (err) {
      this.isRunning = false;
      this.callbacks.onListeningChange?.(false);
      this.callbacks.onError?.(
        err instanceof Error
          ? err.message
          : 'Không thể mở Micro. Hãy cấp quyền Micro trong cài đặt trình duyệt.'
      );
      return false;
    }
  }

  public stop(): void {
    this.isRunning = false;
    this.isWhisperActive = false;
    this.clearSilenceCommitTimer();
    this.clearIosBgWarnTimer();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    }

    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.onerror = null;
        this.recognition.onresult = null;
        this.recognition.stop();
      } catch {
        // Ignore
      }
      this.recognition = null;
    }

    this.stopWhisperResources();
    this.callbacks.onAudioLevel?.(0);
    this.callbacks.onStatusHint?.(null);
    this.callbacks.onListeningChange?.(false);
  }

  private handleVisibilityChange = (): void => {
    if (!this.isRunning || this.isWhisperActive) return;
    if (document.visibilityState === 'hidden' && isIosDevice()) {
      const hiddenAt = Date.now();
      this.clearIosBgWarnTimer();
      this.iosBgWarnTimer = setTimeout(() => {
        if (
          this.isRunning &&
          !this.isWhisperActive &&
          document.visibilityState === 'hidden' &&
          this.lastSpeechResultAt < hiddenAt
        ) {
          this.callbacks.onStatusHint?.(
            'iPhone chặn Web Speech chạy nền! Quay lại app dán Groq Key miễn phí (Cài Đặt) để dịch đè lên YouTube.'
          );
        }
      }, 4500);
    } else {
      this.clearIosBgWarnTimer();
      this.callbacks.onStatusHint?.(null);
    }
  };

  // ---------------------------------------------------------------------------
  // Mode 1: Web Speech API (NO concurrent getUserMedia so iOS mic never conflicts!)
  // ---------------------------------------------------------------------------
  private async startWebSpeechMode(): Promise<void> {
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      throw new Error(
        'Trình duyệt không hỗ trợ Web Speech API. Vào Cài đặt nhập Groq Key miễn phí để dùng Whisper STT.'
      );
    }

    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.handleVisibilityChange);
    }

    this.spawnWebSpeechRecognition(Ctor);
  }

  private spawnWebSpeechRecognition(Ctor: SpeechRecognitionCtor): void {
    if (!this.isRunning) return;
    const rec = new Ctor();
    rec.lang = this.config.sourceLang;
    rec.continuous = !isIosDevice(); // iOS Safari handles single-utterance restart more reliably
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      if (!this.isRunning || this.isPausedForEcho) return;
      this.lastSpeechResultAt = Date.now();
      this.callbacks.onStatusHint?.(null);
      this.callbacks.onAudioLevel?.(0.65);

      let interim = '';
      let finalChunk = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const t = res[0]?.transcript ?? '';
        if (res.isFinal) finalChunk += `${t} `;
        else interim += t;
      }

      if (finalChunk.trim()) {
        this.clearSilenceCommitTimer();
        this.pendingInterim = '';
        this.emitFinalDeduplicated(finalChunk.trim());
      } else if (interim.trim()) {
        this.pendingInterim = interim.trim();
        this.callbacks.onInterim(this.pendingInterim);
        this.clearSilenceCommitTimer();
        this.silenceCommitTimer = setTimeout(() => {
          if (this.isRunning && !this.isPausedForEcho && this.pendingInterim.length >= 2) {
            const commit = this.pendingInterim;
            this.pendingInterim = '';
            this.emitFinalDeduplicated(commit);
          }
        }, 850);
      }
    };

    rec.onerror = (event) => {
      if (!this.isRunning) return;
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        this.callbacks.onError?.('Quyền Micro bị từ chối. Hãy cho phép Micro trong cài đặt Safari/Chrome.');
        this.stop();
      } else if (event.error === 'audio-capture') {
        this.callbacks.onError?.('Không thể thu âm từ Micro. Hãy kiểm tra xem có app khác đang chiếm Micro không.');
      }
    };

    rec.onend = () => {
      if (!this.isRunning) return;
      this.callbacks.onAudioLevel?.(0.12);
      // Flush any leftover interim on iOS end event
      if (!this.isPausedForEcho && this.pendingInterim.trim().length >= 2) {
        const commit = this.pendingInterim.trim();
        this.pendingInterim = '';
        this.emitFinalDeduplicated(commit);
      }
      this.restartTimer = setTimeout(() => {
        if (!this.isRunning) return;
        try {
          rec.start();
        } catch {
          this.spawnWebSpeechRecognition(Ctor);
        }
      }, 220);
    };

    this.recognition = rec;
    rec.start();
  }

  private emitFinalDeduplicated(text: string): void {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const norm = clean.toLowerCase();
    const prevNorm = this.lastCommittedText.toLowerCase();
    if (norm === prevNorm) return;

    let delta = clean;
    if (prevNorm && norm.startsWith(prevNorm) && clean.length > this.lastCommittedText.length + 1) {
      delta = clean.slice(this.lastCommittedText.length).trim();
    }
    this.lastCommittedText = clean;
    if (delta) this.callbacks.onFinal(delta);
  }

  // ---------------------------------------------------------------------------
  // Mode 2: Groq / OpenAI Whisper Chunked VAD (Works in iOS Background PiP!)
  // ---------------------------------------------------------------------------
  private async startWhisperMode(): Promise<void> {
    if (this.config.externalStream) {
      this.mediaStream = this.config.externalStream;
      this.ownsMediaStream = false;
    } else {
      // CRITICAL FOR PHONE MOVIE DUBBING:
      // Disable echoCancellation & noiseSuppression so iOS/Android does NOT erase
      // YouTube/Netflix speaker audio playing from the same device!
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: true,
        },
      });
      this.ownsMediaStream = true;
    }

    this.setupAudioAnalyser(this.mediaStream);
    this.startNextWhisperSegment();
  }

  private startNextWhisperSegment(): void {
    if (!this.isRunning || !this.mediaStream) return;

    const mimeCandidates = [
      'audio/mp4',
      'audio/mp4;codecs=mp4a.40.2',
      'audio/webm;codecs=opus',
      'audio/webm',
    ];
    // Prefer audio/mp4 on iOS Safari, webm/opus on Android/Chrome
    const ordered = isIosDevice()
      ? mimeCandidates
      : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];

    const mimeType = ordered.find((m) => {
      try {
        return typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m);
      } catch {
        return false;
      }
    }) || '';

    const recorder = mimeType
      ? new MediaRecorder(this.mediaStream, { mimeType })
      : new MediaRecorder(this.mediaStream);

    this.recorder = recorder;
    this.recordedChunks = [];
    this.speechDetectedInChunk = false;
    this.peakRmsInChunk = 0;
    this.silenceFrames = 0;
    this.totalFramesInChunk = 0;
    this.echoFramesInChunk = 0;
    this.chunkStartedAt = Date.now();

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.recordedChunks.push(ev.data);
    };

    recorder.onstop = () => {
      const audioMeterSuspended =
        (typeof document !== 'undefined' && document.visibilityState === 'hidden') ||
        !this.audioCtx ||
        this.audioCtx.state !== 'running';

      // Require real audible dialogue (>0.014 RMS ~ 11% meter) in foreground so quiet 4% room hiss
      // or headphone-only playback does NOT waste Groq Whisper hourly quota!
      const hadSpeech =
        audioMeterSuspended ||
        this.speechDetectedInChunk ||
        this.peakRmsInChunk > 0.014;

      const echoRatio =
        this.totalFramesInChunk > 0
          ? this.echoFramesInChunk / this.totalFramesInChunk
          : 0;
      const isEchoDominated = echoRatio > 0.85 && this.config.sourceLang.startsWith('vi');

      const chunks = [...this.recordedChunks];

      if (this.isRunning) {
        this.startNextWhisperSegment();
      }

      if (!hadSpeech && !audioMeterSuspended) {
        this.silentChunkStreak++;
        if (this.silentChunkStreak >= 2 && Date.now() >= this.groqCooldownUntil) {
          this.callbacks.onStatusHint?.(
            'Âm lượng thu quá nhỏ — hãy mở loa ngoài điện thoại lớn hơn (nếu đang đeo tai nghe, micro sẽ không nghe được tiếng phim trên cùng máy).'
          );
        }
        return;
      }

      this.silentChunkStreak = 0;

      if (hadSpeech && !isEchoDominated && chunks.length > 0) {
        const type = recorder.mimeType || mimeType || 'audio/mp4';
        const blob = new Blob(chunks, { type });
        if (blob.size > 1000) {
          void this.transcribeWhisperBlob(blob);
        }
      }
    };

    // Start WITHOUT timeslice so iOS Safari writes a single valid MP4 container with complete moov header!
    recorder.start();
  }

  private async transcribeWhisperBlob(
    blob: Blob,
    retryWithAlternateModel = false
  ): Promise<void> {
    const isGroq = this.config.engine === 'groq-whisper' && Boolean(this.config.groqApiKey?.trim());
    const apiKey = isGroq ? this.config.groqApiKey?.trim() : this.config.openaiApiKey?.trim();
    if (!apiKey) return;

    // Respect active Groq 429 cooldown so we don't hammer the API while rate-limited
    const now = Date.now();
    if (isGroq && now < this.groqCooldownUntil) {
      const waitSec = Math.max(1, Math.ceil((this.groqCooldownUntil - now) / 1000));
      this.callbacks.onStatusHint?.(
        `Groq đang tạm giới hạn tốc độ — tự chạy lại sau ${waitSec} giây...`
      );
      return;
    }

    if (isGroq && !retryWithAlternateModel && now - this.lastWhisperSentAt < 3000) {
      await new Promise((r) => setTimeout(r, 3000 - (now - this.lastWhisperSentAt)));
    }
    if (!this.isRunning) return;
    this.lastWhisperSentAt = Date.now();

    const url = isGroq
      ? 'https://api.groq.com/openai/v1/audio/transcriptions'
      : 'https://api.openai.com/v1/audio/transcriptions';

    let model = 'whisper-1';
    if (isGroq) {
      const useFallback =
        retryWithAlternateModel || Date.now() < this.preferFallbackWhisperUntil;
      model = useFallback ? 'whisper-large-v3' : 'whisper-large-v3-turbo';
    }

    const whisperLang =
      LANGUAGES.find((l) => l.code === this.config.sourceLang)?.whisperCode ??
      this.config.sourceLang.split('-')[0];

    const ext = blob.type.includes('mp4') || blob.type.includes('m4a')
      ? 'mp4'
      : blob.type.includes('ogg')
        ? 'ogg'
        : 'webm';
    const formData = new FormData();
    formData.append('file', blob, `movie-clip.${ext}`);
    formData.append('model', model);
    formData.append('language', whisperLang);
    formData.append('response_format', 'verbose_json');
    formData.append('temperature', '0');

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: formData,
      });
      if (!res.ok) {
        if (res.status === 429 && isGroq && !retryWithAlternateModel) {
          this.preferFallbackWhisperUntil = Date.now() + 30000;
          await this.transcribeWhisperBlob(blob, true);
          return;
        }

        let detail = '';
        try {
          const errJson = (await res.json()) as { error?: { message?: string } };
          detail = errJson.error?.message ?? '';
        } catch {
          // Ignore
        }
        if (res.status === 401) {
          this.callbacks.onError?.(
            `${isGroq ? 'Groq' : 'OpenAI'} API Key không hợp lệ (401). Hãy kiểm tra lại trong Cài Đặt.`
          );
        } else if (res.status === 429) {
          // Parse Retry-After header (seconds) or default to 15s backoff
          const retryHeader = res.headers.get('retry-after');
          const parsedSec = retryHeader ? parseInt(retryHeader, 10) : NaN;
          const waitSec = Number.isFinite(parsedSec) && parsedSec > 0
            ? Math.min(parsedSec, 180)
            : 15;
          this.groqCooldownUntil = Date.now() + waitSec * 1000;

          const shortMsg = detail.includes('hour') || detail.includes('day')
            ? `Key Groq đã chạm hạn mức giờ/ngày (${detail.slice(0, 90)}). Đợi ${waitSec}s hoặc đổi Key mới trong Cài Đặt.`
            : `Groq tạm giới hạn tốc độ — tự chạy lại sau ${waitSec} giây...`;
          this.callbacks.onStatusHint?.(shortMsg);
        } else {
          this.callbacks.onError?.(
            `Lỗi Whisper (${res.status}): ${detail || 'Không đọc được định dạng âm thanh.'}`
          );
        }
        return;
      }

      this.groqCooldownUntil = 0;

      const data = (await res.json()) as {
        text?: string;
        segments?: Array<{ no_speech_prob?: number; avg_logprob?: number }>;
      };

      const segs = data.segments ?? [];
      if (segs.length > 0 && segs.every((s) => (s.no_speech_prob ?? 0) > 0.82)) {
        return;
      }

      const text = (data.text || '').trim();
      if (
        text &&
        text.length >= 2 &&
        !/^(thank you\.?|thanks for watching\.?|subtitles by|you\.?|谢谢观看|感谢观看|字幕由|请不吝点赞|谢谢大家|字幕制作)$/i.test(
          text
        )
      ) {
        this.lastSpeechResultAt = Date.now();
        this.callbacks.onStatusHint?.(null);
        this.callbacks.onFinal(text);
      }
    } catch (err) {
      this.callbacks.onStatusHint?.(
        `Lỗi mạng khi gửi âm thanh: ${err instanceof Error ? err.message : 'Kiểm tra kết nối'}`
      );
    }
  }

  private setupAudioAnalyser(stream: MediaStream): void {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    const ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);

    this.audioCtx = ctx;
    this.analyser = analyser;

    const data = new Uint8Array(analyser.fftSize);
    this.meterTimer = setInterval(() => {
      if (!this.analyser || !this.isRunning) return;
      if (this.audioCtx && this.audioCtx.state === 'suspended') {
        this.audioCtx.resume().catch(() => undefined);
      }
      this.analyser.getByteTimeDomainData(data);

      let sumSq = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / data.length);
      if (rms > this.peakRmsInChunk) this.peakRmsInChunk = rms;

      this.totalFramesInChunk++;
      if (this.isPausedForEcho) {
        this.echoFramesInChunk++;
      }

      this.callbacks.onAudioLevel?.(Math.min(1, rms * 8));

      if (this.recorder && this.recorder.state === 'recording') {
        const elapsed = Date.now() - this.chunkStartedAt;
        if (rms > 0.015) {
          this.speechDetectedInChunk = true;
          this.silenceFrames = 0;
        } else {
          this.silenceFrames++;
        }

        // Quota-friendly smooth pacing (4.2s - 6.2s):
        // ~10-12 requests/min (uses half of Groq hourly audio quota & captures complete movie lines!)
        const shouldCut =
          (this.speechDetectedInChunk && this.silenceFrames >= 6 && elapsed >= 4200) ||
          elapsed >= 6200;

        if (shouldCut) {
          try {
            this.recorder.stop();
          } catch {
            // Ignore
          }
        }
      }
    }, 80);
  }

  private stopWhisperResources(): void {
    if (this.meterTimer) {
      clearInterval(this.meterTimer);
      this.meterTimer = null;
    }
    if (this.recorder && this.recorder.state !== 'inactive') {
      try {
        this.recorder.onstop = null;
        this.recorder.stop();
      } catch {
        // Ignore
      }
    }
    this.recorder = null;
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
    }
    this.analyser = null;
    if (this.mediaStream && this.ownsMediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
    }
    this.mediaStream = null;
    this.ownsMediaStream = false;
  }

  private clearSilenceCommitTimer(): void {
    if (this.silenceCommitTimer) {
      clearTimeout(this.silenceCommitTimer);
      this.silenceCommitTimer = null;
    }
  }

  private clearIosBgWarnTimer(): void {
    if (this.iosBgWarnTimer) {
      clearTimeout(this.iosBgWarnTimer);
      this.iosBgWarnTimer = null;
    }
  }
}
