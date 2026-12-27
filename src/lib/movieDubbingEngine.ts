import type { MovieDubSettings } from '@/types/translator';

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
  /** Custom ducking callback for YouTube YT.Player or Web Audio GainNode (works on iOS!) */
  onDuckChange?: (ducked: boolean, targetVolume: number) => void;
}

const MAX_QUEUE_SIZE = 2;
const STALE_LINE_MS = 6500;
const ECHO_TAIL_COOLDOWN_MS = 350;

/**
 * Movie Dubbing Engine engineered to NEVER pause playing <video> or YouTube iframes on iOS Safari!
 *
 * Why: On iOS, calling HTMLAudioElement.play() immediately sends a media interruption that pauses
 * any active <video> or YouTube iframe. Therefore we NEVER play <audio> elements here:
 * - Default voice: window.speechSynthesis (OS speech channel -> mixes cleanly with video!).
 * - OpenAI TTS (optional): Web Audio API decodeAudioData + AudioBufferSourceNode (mixes cleanly!).
 */
export class MovieDubbingEngine {
  private queue: DubbingQueueItem[] = [];
  private isSpeaking = false;
  private lastSpokenNormalized = '';
  private lastSpokeEndedAt = 0;
  private webAudioCtx: AudioContext | null = null;
  private activeBufferSource: AudioBufferSourceNode | null = null;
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

  public setDuckCallback(cb?: (ducked: boolean, targetVolume: number) => void): void {
    this.callbacks.onDuckChange = cb;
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
   * Unlocks speechSynthesis & Web Audio (NEVER HTMLAudioElement!) inside user tap
   * so iOS Safari does NOT pause YouTube or local <video> elements.
   */
  public unlockOnUserGesture(): void {
    if (typeof window === 'undefined') return;

    if ('speechSynthesis' in window) {
      try {
        const synth = window.speechSynthesis;
        if (synth.paused) synth.resume();
        if (!synth.speaking) {
          const primer = new SpeechSynthesisUtterance('.');
          primer.volume = 0.01;
          primer.rate = 2.0;
          synth.speak(primer);
        }
      } catch {
        // Ignore
      }
    }

    if (this.settings.useOpenAiTts && this.openAiApiKey) {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx && !this.webAudioCtx) {
          this.webAudioCtx = new AudioCtx();
        }
        if (this.webAudioCtx?.state === 'suspended') {
          void this.webAudioCtx.resume().catch(() => undefined);
        }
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
        await this.speakWithOpenAiWebAudio(next.text, rate);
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

  /**
   * Plays OpenAI TTS through Web Audio API (AudioBufferSourceNode) instead of HTMLAudioElement
   * so iOS Safari mixes it cleanly without pausing the playing movie!
   */
  private async speakWithOpenAiWebAudio(text: string, rate: number): Promise<void> {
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

    const arrayBuffer = await res.arrayBuffer();
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!this.webAudioCtx) {
      this.webAudioCtx = new AudioCtx();
    }
    if (this.webAudioCtx.state === 'suspended') {
      await this.webAudioCtx.resume();
    }

    const audioBuffer = await this.webAudioCtx.decodeAudioData(arrayBuffer.slice(0));
    await new Promise<void>((resolve) => {
      if (!this.webAudioCtx) {
        resolve();
        return;
      }
      const source = this.webAudioCtx.createBufferSource();
      const gain = this.webAudioCtx.createGain();
      gain.gain.value = this.settings.dubVolume;
      source.buffer = audioBuffer;
      source.connect(gain);
      gain.connect(this.webAudioCtx.destination);
      this.activeBufferSource = source;
      source.onended = () => {
        if (this.activeBufferSource === source) this.activeBufferSource = null;
        resolve();
      };
      source.start(0);
    });
  }

  private speakWithWebSpeech(text: string, lang: string, rate: number): Promise<void> {
    return new Promise((resolve) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        resolve();
        return;
      }
      const synth = window.speechSynthesis;

      const startSpeaking = () => {
        if (synth.paused) synth.resume();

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

        const estMs = Math.max(
          4500,
          Math.ceil((text.length / 10) * 1000 * (1.2 / rate)) + 2500
        );
        const timer = setTimeout(done, estMs);

        const wrappedDone = () => {
          clearTimeout(timer);
          done();
        };
        utter.onend = wrappedDone;
        utter.onerror = wrappedDone;

        this.clearIosKeepAlive();
        this.iosKeepAliveTimer = setInterval(() => {
          if (synth.paused) synth.resume();
        }, 3000);

        synth.speak(utter);
      };

      // CRITICAL iOS SAFARI FIX:
      // Calling synth.cancel() synchronously right before synth.speak() silently cancels
      // the NEW utterance on iOS Safari! Only cancel if actively speaking, then wait 60ms.
      if (synth.speaking || synth.pending) {
        synth.cancel();
        setTimeout(startSpeaking, 65);
      } else {
        startSpeaking();
      }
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
    const target = Math.max(0.05, Math.min(1, this.settings.duckingVolume));
    this.callbacks.onDuckChange?.(true, target);
    if (this.duckedVideo) {
      if (this.duckedVideo.volume > target + 0.05) {
        this.originalVideoVolume = this.duckedVideo.volume;
      }
      try {
        this.duckedVideo.volume = target;
      } catch {
        // iOS video.volume is read-only; handled by onDuckChange GainNode
      }
    }
  }

  private restoreVideoVolume(): void {
    const restored = Math.max(0.1, Math.min(1, this.originalVideoVolume));
    this.callbacks.onDuckChange?.(false, 1.0);
    if (this.duckedVideo) {
      try {
        this.duckedVideo.volume = restored;
      } catch {
        // Ignore on iOS
      }
    }
  }

  private stopCurrentPlaybackOnly(): void {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore
      }
    }
    if (this.activeBufferSource) {
      try {
        this.activeBufferSource.stop();
      } catch {
        // Ignore
      }
      this.activeBufferSource = null;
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
