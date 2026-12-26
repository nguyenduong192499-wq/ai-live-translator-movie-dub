import { LANGUAGES, type SttEngine } from '@/types/translator';

export interface SpeechRecognizerCallbacks {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onAudioLevel?: (level: number) => void;
  onError?: (message: string) => void;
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

export class MovieSpeechRecognizer {
  private callbacks: SpeechRecognizerCallbacks;
  private config: SpeechRecognizerConfig;

  private isRunning = false;
  private isPausedForEcho = false;

  private recognition: SpeechRecognitionLike | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private silenceCommitTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingInterim = '';
  private lastCommittedText = '';

  private mediaStream: MediaStream | null = null;
  private ownsMediaStream = false;
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private meterTimer: ReturnType<typeof setInterval> | null = null;
  private recorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private speechDetectedInChunk = false;
  private silenceFrames = 0;
  private chunkStartedAt = 0;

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

    const useWhisper =
      (this.config.engine === 'groq-whisper' && Boolean(this.config.groqApiKey?.trim())) ||
      (this.config.engine === 'openai-whisper' && Boolean(this.config.openaiApiKey?.trim())) ||
      Boolean(this.config.externalStream);

    try {
      if (useWhisper) {
        await this.startWhisperMode();
      } else {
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
          : 'Không thể mở Micro. Hãy kiểm tra quyền Micro trong trình duyệt.'
      );
      return false;
    }
  }

  public stop(): void {
    this.isRunning = false;
    this.clearSilenceCommitTimer();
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
    this.callbacks.onListeningChange?.(false);
  }

  private async startWebSpeechMode(): Promise<void> {
    const win = window as unknown as {
      SpeechRecognition?: SpeechRecognitionCtor;
      webkitSpeechRecognition?: SpeechRecognitionCtor;
    };
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      throw new Error(
        'Trình duyệt không hỗ trợ Web Speech API. Vào Cài đặt nhập Groq/OpenAI Key để dùng Whisper STT.'
      );
    }

    void this.tryStartMicMeter();
    this.spawnWebSpeechRecognition(Ctor);
  }

  private spawnWebSpeechRecognition(Ctor: SpeechRecognitionCtor): void {
    if (!this.isRunning) return;
    const rec = new Ctor();
    rec.lang = this.config.sourceLang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      if (!this.isRunning || this.isPausedForEcho) return;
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
          if (this.isRunning && !this.isPausedForEcho && this.pendingInterim.length >= 4) {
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
        this.callbacks.onError?.('Quyền Micro bị từ chối. Hãy cho phép Micro trong cài đặt trình duyệt.');
        this.stop();
      }
    };

    rec.onend = () => {
      if (!this.isRunning) return;
      this.restartTimer = setTimeout(() => {
        if (!this.isRunning) return;
        try {
          rec.start();
        } catch {
          this.spawnWebSpeechRecognition(Ctor);
        }
      }, 280);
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
    if (prevNorm && norm.startsWith(prevNorm) && clean.length > this.lastCommittedText.length + 2) {
      delta = clean.slice(this.lastCommittedText.length).trim();
    }
    this.lastCommittedText = clean;
    if (delta) this.callbacks.onFinal(delta);
  }

  private async startWhisperMode(): Promise<void> {
    if (this.config.externalStream) {
      this.mediaStream = this.config.externalStream;
      this.ownsMediaStream = false;
    } else {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      this.ownsMediaStream = true;
    }

    this.setupAudioAnalyser(this.mediaStream);
    this.startNextWhisperSegment();
  }

  private startNextWhisperSegment(): void {
    if (!this.isRunning || !this.mediaStream) return;
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/mp4')
        ? 'audio/mp4'
        : '';

    const recorder = mimeType
      ? new MediaRecorder(this.mediaStream, { mimeType })
      : new MediaRecorder(this.mediaStream);

    this.recorder = recorder;
    this.recordedChunks = [];
    this.speechDetectedInChunk = false;
    this.silenceFrames = 0;
    this.chunkStartedAt = Date.now();

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) this.recordedChunks.push(ev.data);
    };

    recorder.onstop = () => {
      const hadSpeech = this.speechDetectedInChunk;
      const chunks = [...this.recordedChunks];
      const wasEcho = this.isPausedForEcho;

      if (this.isRunning) this.startNextWhisperSegment();

      if (hadSpeech && !wasEcho && chunks.length > 0) {
        const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size > 2000) void this.transcribeWhisperBlob(blob);
      }
    };

    recorder.start(250);
  }

  private async transcribeWhisperBlob(blob: Blob): Promise<void> {
    const isGroq = this.config.engine === 'groq-whisper' && Boolean(this.config.groqApiKey?.trim());
    const apiKey = isGroq ? this.config.groqApiKey?.trim() : this.config.openaiApiKey?.trim();
    if (!apiKey) return;

    const url = isGroq
      ? 'https://api.groq.com/openai/v1/audio/transcriptions'
      : 'https://api.openai.com/v1/audio/transcriptions';
    const model = isGroq ? 'whisper-large-v3-turbo' : 'whisper-1';
    const whisperLang =
      LANGUAGES.find((l) => l.code === this.config.sourceLang)?.whisperCode ??
      this.config.sourceLang.split('-')[0];

    const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
    const formData = new FormData();
    formData.append('file', blob, `clip.${ext}`);
    formData.append('model', model);
    formData.append('language', whisperLang);
    formData.append('response_format', 'json');
    formData.append('temperature', '0');

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: formData,
      });
      if (!res.ok) return;
      const data = (await res.json()) as { text?: string };
      const text = (data.text || '').trim();
      if (
        text &&
        text.length >= 2 &&
        !/^(thank you\.?|thanks for watching\.?|subtitles by|you\.?)$/i.test(text)
      ) {
        this.callbacks.onFinal(text);
      }
    } catch {
      // Ignore transient errors
    }
  }

  private async tryStartMicMeter(): Promise<void> {
    try {
      if (!navigator.mediaDevices?.getUserMedia) return;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (!this.isRunning) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.mediaStream = stream;
      this.ownsMediaStream = true;
      this.setupAudioAnalyser(stream);
    } catch {
      // Optional meter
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
      this.analyser.getByteTimeDomainData(data);
      let sumSq = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / data.length);
      this.callbacks.onAudioLevel?.(this.isPausedForEcho ? 0 : Math.min(1, rms * 5.5));

      if (this.recorder && this.recorder.state === 'recording') {
        const elapsed = Date.now() - this.chunkStartedAt;
        if (!this.isPausedForEcho && rms > 0.025) {
          this.speechDetectedInChunk = true;
          this.silenceFrames = 0;
        } else {
          this.silenceFrames++;
        }

        if (
          (this.speechDetectedInChunk && this.silenceFrames >= 8 && elapsed >= 1400) ||
          elapsed >= 4500
        ) {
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
}
