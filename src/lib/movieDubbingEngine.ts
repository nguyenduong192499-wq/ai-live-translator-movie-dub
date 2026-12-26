import { LANGUAGES, type MovieDubSettings } from '@/types/translator';

interface DubbingQueueItem {
  id: string;
  text: string;
  lang: string;
  enqueuedAt: number;
}

export interface DubbingEngineCallbacks {
  onSpeakingChange?: (isSpeaking: boolean, currentText: string) => void;
  onQueueChange?: (queueLength: number) => void;
  onError?: (message: string) => void;
}

const MAX_QUEUE_SIZE = 2;
const STALE_LINE_MS = 6500;
const ECHO_TAIL_COOLDOWN_MS = 350;

// Tiny 44-byte silent WAV used to unlock HTMLAudioElement inside iOS user tap
const SILENT_WAV_DATA_URI =
  'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';

export class MovieDubbingEngine {
  private queue: DubbingQueueItem[] = [];
  private isSpeaking = false;
  private lastSpokenNormalized = '';
  private lastSpokeEndedAt = 0;
  private reusableAudio: HTMLAudioElement | null = null;
  private activeObjectUrl: string | null = null;
  private tailTimer: ReturnType<typeof setTimeout> | null = null;
  private iosKeepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private duckedVideo: HTMLVideoElement | null = null;
  private originalVideoVolume = 1;

  private settings: MovieDubSettings;
  private openAiApiKey = '';
  private callbacks: DubbingEngineCallbacks;

  constructor(settings: MovieDubSettings, callbacks: DubbingEngineCallbacks = {}) {
    this.settings = { ...settings };
    this.callbacks = callbacks;
  }

  public updateSettings(settings: MovieDubSettings, openAiApiKey?: string): void {
    this.settings = { ...settings };
    if (typeof openAiApiKey === 'string') {
      this.openAiApiKey = openAiApiKey.trim();
    }
  }

  public attachDuckingVideo(video: HTMLVideoElement | null): void {
    if (this.duckedVideo && this.duckedVideo !== video) {
      this.restoreVideoVolume();
    }
    this.duckedVideo = video;
    if (video) {
      this.originalVideoVolume = video.volume;
    }
  }

  /**
   * Unlocks BOTH HTMLAudioElement and speechSynthesis inside a direct user tap.
   * Reusing the same unlocked HTMLAudioElement lets iOS Safari continue speaking
   * Vietnamese dubbing in the background while PiP floats over YouTube!
   */
  public unlockOnUserGesture(): void {
    if (typeof window === 'undefined') return;

    try {
      if (!this.reusableAudio) {
        const audio = new Audio();
        audio.setAttribute('playsinline', '');
        audio.setAttribute('webkit-playsinline', '');
        this.reusableAudio = audio;
      }
      this.reusableAudio.src = SILENT_WAV_DATA_URI;
      this.reusableAudio.volume = 0.01;
      void this.reusableAudio.play().catch(() => undefined);
    } catch {
      // Ignore
    }

    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const primer = new SpeechSynthesisUtterance(' ');
        primer.volume = 0;
        primer.rate = 10;
        window.speechSynthesis.speak(primer);
      } catch {
        // Ignore
      }
    }
  }

  public getAvailableVoices(targetLang?: string): SpeechSynthesisVoice[] {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return [];
    const all = window.speechSynthesis.getVoices();
    if (!targetLang) return all;
    const prefix = targetLang.split('-')[0].toLowerCase();
    const matched = all.filter((v) => v.lang.toLowerCase().startsWith(prefix));
    return matched.length > 0 ? matched : all;
  }

  public enqueue(id: string, text: string, lang?: string): void {
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean || !this.settings.dubbingEnabled) return;

    const targetLang = lang || this.settings.targetLang;

    if (this.settings.interruptOldLine && this.isSpeaking) {
      this.stopCurrentPlaybackOnly();
      this.queue = [];
    }

    while (this.queue.length >= MAX_QUEUE_SIZE) {
      this.queue.shift();
    }

    this.queue.push({ id, text: clean, lang: targetLang, enqueuedAt: Date.now() });
    this.callbacks.onQueueChange?.(this.queue.length);

    if (!this.isSpeaking) {
      void this.processNext();
    }
  }

  public isLikelyEcho(transcript: string): boolean {
    const norm = this.normalize(transcript);
    if (!norm || !this.lastSpokenNormalized) return false;
    if (!this.isSpeaking && Date.now() - this.lastSpokeEndedAt > 1800) return false;
    if (this.lastSpokenNormalized.includes(norm) || norm.includes(this.lastSpokenNormalized)) {
      return true;
    }
    const a = new Set(norm.split(' ').filter((w) => w.length > 1));
    const b = new Set(this.lastSpokenNormalized.split(' ').filter((w) => w.length > 1));
    if (!a.size || !b.size) return false;
    let overlap = 0;
    a.forEach((w) => {
      if (b.has(w)) overlap++;
    });
    return overlap / Math.min(a.size, b.size) >= 0.65;
  }

  public stop(): void {
    this.queue = [];
    this.callbacks.onQueueChange?.(0);
    this.stopCurrentPlaybackOnly();
    this.clearTimers();
    this.isSpeaking = false;
    this.restoreVideoVolume();
    this.callbacks.onSpeakingChange?.(false, '');
  }

  private async processNext(): Promise<void> {
    if (this.isSpeaking) return;
    const now = Date.now();
    while (this.queue.length > 1 && now - this.queue[0].enqueuedAt > STALE_LINE_MS) {
      this.queue.shift();
    }

    const next = this.queue.shift();
    this.callbacks.onQueueChange?.(this.queue.length);
    if (!next) {
      this.restoreVideoVolume();
      return;
    }

    this.isSpeaking = true;
    this.lastSpokenNormalized = this.normalize(next.text);
    this.duckVideoVolume();
    this.callbacks.onSpeakingChange?.(true, next.text);

    const rate = this.computeCatchUpRate(next.text);

    try {
      if (this.settings.useOpenAiTts && this.openAiApiKey) {
        await this.speakWithOpenAiTts(next.text, rate);
      } else if (!this.settings.voiceURI && next.text.length <= 180) {
        // Primary: background-safe natural HTMLAudio TTS (works in iOS PiP background!)
        // Falls back instantly to device speechSynthesis if offline or blocked.
        try {
          await this.speakWithFreeAudioTts(next.text, next.lang, rate);
        } catch {
          await this.speakWithWebSpeech(next.text, next.lang, rate);
        }
      } else {
        await this.speakWithWebSpeech(next.text, next.lang, rate);
      }
    } catch {
      await this.speakWithWebSpeech(next.text, next.lang, rate);
    }

    this.lastSpokeEndedAt = Date.now();
    this.isSpeaking = false;

    if (this.queue.length > 0) {
      void this.processNext();
    } else {
      this.clearTailTimer();
      this.tailTimer = setTimeout(() => {
        if (!this.isSpeaking) {
          this.restoreVideoVolume();
          this.callbacks.onSpeakingChange?.(false, '');
        }
      }, ECHO_TAIL_COOLDOWN_MS);
    }
  }

  private computeCatchUpRate(text: string): number {
    let rate = this.settings.speechRate;
    if (!this.settings.autoCatchUpSpeed) return Math.min(1.8, Math.max(0.7, rate));
    if (this.queue.length > 0) rate += 0.16;
    if (text.length > 75) rate += 0.12;
    else if (text.length > 45) rate += 0.06;
    return Math.min(1.65, Math.max(0.75, Number(rate.toFixed(2))));
  }

  private speakWithFreeAudioTts(
    text: string,
    lang: string,
    rate: number
  ): Promise<void> {
    const tl =
      LANGUAGES.find((l) => l.code === lang)?.gtCode ?? lang.split('-')[0];
    const url = `https://translate.googleapis.com/translate_tts?ie=UTF-8&client=gtx&tl=${encodeURIComponent(
      tl
    )}&q=${encodeURIComponent(text)}`;
    return this.playAudioUrl(url, rate, false);
  }

  private async speakWithOpenAiTts(text: string, rate: number): Promise<void> {
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.openAiApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'tts-1',
        voice: this.settings.openAiVoice || 'nova',
        input: text,
        speed: Math.min(2.0, Math.max(0.5, rate)),
        response_format: 'mp3',
      }),
    });
    if (!res.ok) throw new Error(`OpenAI TTS HTTP ${res.status}`);

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    await this.playAudioUrl(url, 1.0, true);
  }

  private playAudioUrl(
    url: string,
    playbackRate: number,
    isObjectUrl: boolean
  ): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!this.reusableAudio) {
        const a = new Audio();
        a.setAttribute('playsinline', '');
        a.setAttribute('webkit-playsinline', '');
        this.reusableAudio = a;
      }

      this.revokeActiveObjectUrl();
      if (isObjectUrl) this.activeObjectUrl = url;

      const audio = this.reusableAudio;
      audio.pause();
      audio.src = url;
      audio.volume = this.settings.dubVolume;
      audio.playbackRate = Math.min(2.0, Math.max(0.65, playbackRate));

      let settled = false;
      const cleanup = () => {
        audio.onended = null;
        audio.onerror = null;
        clearTimeout(timeout);
        if (isObjectUrl) this.revokeActiveObjectUrl();
      };

      const timeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      }, 9000);

      audio.onended = () => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      audio.onerror = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('Audio TTS load/playback error'));
      };

      audio.play().catch((err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      });
    });
  }

  private speakWithWebSpeech(text: string, lang: string, rate: number): Promise<void> {
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resolve();
        return;
      }
      const synth = window.speechSynthesis;
      synth.cancel();

      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang;
      utter.rate = rate;
      utter.pitch = this.settings.speechPitch;
      utter.volume = this.settings.dubVolume;

      const voice = this.pickBestVoice(lang);
      if (voice) utter.voice = voice;

      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        this.clearIosKeepAlive();
        resolve();
      };

      const estMs = Math.max(4500, Math.ceil((text.length / 10) * 1000 * (1.2 / rate)) + 2500);
      const timer = setTimeout(done, estMs);

      const wrappedDone = () => {
        clearTimeout(timer);
        done();
      };
      utter.onend = wrappedDone;
      utter.onerror = wrappedDone;

      this.clearIosKeepAlive();
      this.iosKeepAliveTimer = setInterval(() => {
        if (synth.speaking && !synth.paused) synth.resume();
      }, 4000);

      synth.speak(utter);
    });
  }

  private pickBestVoice(lang: string): SpeechSynthesisVoice | null {
    const voices = this.getAvailableVoices();
    if (!voices.length) return null;
    if (this.settings.voiceURI) {
      const picked = voices.find((v) => v.voiceURI === this.settings.voiceURI);
      if (picked) return picked;
    }
    const prefix = lang.split('-')[0].toLowerCase();
    const matching = voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
    if (!matching.length) return null;

    const score = (v: SpeechSynthesisVoice): number => {
      const n = v.name.toLowerCase();
      let s = 0;
      if (n.includes('google')) s += 40;
      if (n.includes('enhanced') || n.includes('premium') || n.includes('natural')) s += 35;
      if (n.includes('linh') || n.includes('an') || n.includes('siri')) s += 30;
      if (v.localService) s += 10;
      return s;
    };
    return [...matching].sort((a, b) => score(b) - score(a))[0];
  }

  private duckVideoVolume(): void {
    if (!this.duckedVideo) return;
    if (this.duckedVideo.volume > this.settings.duckingVolume + 0.05) {
      this.originalVideoVolume = this.duckedVideo.volume;
    }
    this.duckedVideo.volume = Math.max(0.05, Math.min(1, this.settings.duckingVolume));
  }

  private restoreVideoVolume(): void {
    if (!this.duckedVideo) return;
    this.duckedVideo.volume = Math.max(0.1, Math.min(1, this.originalVideoVolume));
  }

  private stopCurrentPlaybackOnly(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    if (this.reusableAudio) {
      try {
        this.reusableAudio.pause();
        this.reusableAudio.onended = null;
        this.reusableAudio.onerror = null;
      } catch {
        // Ignore
      }
    }
    this.revokeActiveObjectUrl();
  }

  private revokeActiveObjectUrl(): void {
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
  }

  private clearTailTimer(): void {
    if (this.tailTimer) {
      clearTimeout(this.tailTimer);
      this.tailTimer = null;
    }
  }

  private clearIosKeepAlive(): void {
    if (this.iosKeepAliveTimer) {
      clearInterval(this.iosKeepAliveTimer);
      this.iosKeepAliveTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearTailTimer();
    this.clearIosKeepAlive();
  }

  private normalize(text: string): string {
    return text
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
}
