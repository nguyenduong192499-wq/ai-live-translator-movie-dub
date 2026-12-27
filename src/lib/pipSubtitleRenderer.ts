import type { PipState } from '@/types/translator';

export interface PipRenderPayload {
  translated: string;
  original: string;
  showOriginal: boolean;
  isListening: boolean;
  isSpeaking: boolean;
  isTranslating: boolean;
  dubbingEnabled: boolean;
  audioLevel: number;
  fontSize: 'sm' | 'md' | 'lg';
  sourceLabel?: string;
}

interface WebKitVideoElement extends HTMLVideoElement {
  webkitSupportsPresentationMode?: (mode: string) => boolean;
  webkitSetPresentationMode?: (mode: 'inline' | 'picture-in-picture' | 'fullscreen') => void;
  webkitPresentationMode?: 'inline' | 'picture-in-picture' | 'fullscreen';
}

const CANVAS_WIDTH = 860;
const CANVAS_HEIGHT = 320;
const RENDER_INTERVAL_MS = 100;

/**
 * Renders live bilingual movie subtitles onto a Canvas and streams it into a
 * <video> element ONLY when the user activates Picture-in-Picture.
 *
 * IMPORTANT FOR iOS SAFARI:
 * Never attach srcObject / silentAudioTrack / autoplay while PiP is inactive,
 * otherwise the hidden <video> steals iOS AVAudioSession and pauses YouTube / local video!
 */
export class PipSubtitleRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private previewCanvas: HTMLCanvasElement | null = null;
  private video: WebKitVideoElement | null = null;
  private stream: MediaStream | null = null;
  private silentAudioCtx: AudioContext | null = null;
  private renderTimer: ReturnType<typeof setInterval> | null = null;
  private tick = 0;

  private payload: PipRenderPayload = {
    translated: 'Sẵn sàng dịch & lồng tiếng phim!',
    original: '',
    showOriginal: true,
    isListening: false,
    isSpeaking: false,
    isTranslating: false,
    dubbingEnabled: true,
    audioLevel: 0,
    fontSize: 'md',
  };

  private onStateChange?: (state: PipState) => void;
  private pipState: PipState = {
    supported: false,
    active: false,
    mode: 'none',
    error: null,
  };

  constructor(onStateChange?: (state: PipState) => void) {
    this.onStateChange = onStateChange;
    this.canvas = document.createElement('canvas');
    this.canvas.width = CANVAS_WIDTH;
    this.canvas.height = CANVAS_HEIGHT;

    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.drawFrame();
  }

  public attachPreviewCanvas(canvas: HTMLCanvasElement | null): void {
    this.previewCanvas = canvas;
    if (canvas) {
      canvas.width = CANVAS_WIDTH;
      canvas.height = CANVAS_HEIGHT;
      this.drawFrame();
    }
  }

  public attachVideo(videoElement: HTMLVideoElement): PipState {
    this.detachVideoListeners();
    const video = videoElement as WebKitVideoElement;
    this.video = video;

    video.muted = true;
    video.playsInline = true;
    video.autoplay = false;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');

    const supportsStandardPip =
      typeof document !== 'undefined' &&
      'pictureInPictureEnabled' in document &&
      Boolean(document.pictureInPictureEnabled) &&
      typeof video.requestPictureInPicture === 'function';

    const supportsWebKitPip =
      typeof video.webkitSupportsPresentationMode === 'function' &&
      video.webkitSupportsPresentationMode('picture-in-picture');

    video.addEventListener('enterpictureinpicture', this.handleEnterPip);
    video.addEventListener('leavepictureinpicture', this.handleLeavePip);
    video.addEventListener('webkitpresentationmodechanged', this.handleWebKitModeChange);

    // Do NOT attach MediaStream or play here — wait until openPip() so iOS never pauses other videos!
    this.emitState({
      supported: supportsStandardPip || supportsWebKitPip,
      active: false,
      mode: 'none',
      error: null,
    });
    return { ...this.pipState };
  }

  public update(partial: Partial<PipRenderPayload>): void {
    this.payload = { ...this.payload, ...partial };
    this.drawFrame();
  }

  public async openPip(): Promise<boolean> {
    if (!this.video) {
      this.emitState({ ...this.pipState, error: 'Video PiP chưa sẵn sàng.' });
      return false;
    }

    try {
      this.ensureStreamAttached();
      this.startRenderLoop();
      this.drawFrame();

      if (this.video.paused) {
        await this.video.play();
      }

      if (
        typeof this.video.webkitSupportsPresentationMode === 'function' &&
        this.video.webkitSupportsPresentationMode('picture-in-picture') &&
        typeof this.video.webkitSetPresentationMode === 'function'
      ) {
        this.video.webkitSetPresentationMode('picture-in-picture');
        this.emitState({ supported: true, active: true, mode: 'webkit-pip', error: null });
        return true;
      }

      if (
        'pictureInPictureEnabled' in document &&
        document.pictureInPictureEnabled &&
        typeof this.video.requestPictureInPicture === 'function'
      ) {
        if (document.pictureInPictureElement !== this.video) {
          await this.video.requestPictureInPicture();
        }
        this.emitState({ supported: true, active: true, mode: 'video-pip', error: null });
        return true;
      }

      this.releasePipStream();
      this.emitState({
        supported: false,
        active: false,
        mode: 'none',
        error:
          'Trình duyệt này chưa hỗ trợ PiP. Hãy dùng chế độ Link YouTube ngay trong app hoặc Chia đôi màn hình.',
      });
      return false;
    } catch (err) {
      this.releasePipStream();
      this.emitState({
        ...this.pipState,
        active: false,
        error: err instanceof Error ? err.message : 'Không thể bật cửa sổ nổi PiP.',
      });
      return false;
    }
  }

  public async closePip(): Promise<void> {
    try {
      if (
        this.video?.webkitPresentationMode === 'picture-in-picture' &&
        typeof this.video.webkitSetPresentationMode === 'function'
      ) {
        this.video.webkitSetPresentationMode('inline');
      } else if (typeof document !== 'undefined' && document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      }
    } catch {
      // Ignore
    }
    this.releasePipStream();
    this.emitState({ ...this.pipState, active: false, mode: 'none' });
  }

  public startRenderLoop(): void {
    if (this.renderTimer) return;
    this.renderTimer = setInterval(() => {
      this.tick = (this.tick + 1) % 10000;
      this.drawFrame();
    }, RENDER_INTERVAL_MS);
  }

  public stopRenderLoop(): void {
    if (this.renderTimer) {
      clearInterval(this.renderTimer);
      this.renderTimer = null;
    }
  }

  public destroy(): void {
    this.stopRenderLoop();
    this.detachVideoListeners();
    this.releasePipStream();
    this.video = null;
    this.previewCanvas = null;
  }

  private ensureStreamAttached(): void {
    if (!this.video) return;
    if (!this.stream) {
      const canvasStream = this.canvas.captureStream(15);
      const tracks: MediaStreamTrack[] = [...canvasStream.getVideoTracks()];
      const silentTrack = this.createSilentAudioTrack();
      if (silentTrack) tracks.push(silentTrack);
      this.stream = new MediaStream(tracks);
    }
    if (this.video.srcObject !== this.stream) {
      this.video.srcObject = this.stream;
    }
  }

  private releasePipStream(): void {
    if (this.video) {
      try {
        this.video.pause();
        this.video.srcObject = null;
      } catch {
        // Ignore
      }
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.silentAudioCtx) {
      this.silentAudioCtx.close().catch(() => undefined);
      this.silentAudioCtx = null;
    }
  }

  private createSilentAudioTrack(): MediaStreamTrack | null {
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const dest = ctx.createMediaStreamDestination();
      gain.gain.value = 0.00001;
      osc.connect(gain);
      gain.connect(dest);
      osc.start();
      this.silentAudioCtx = ctx;
      return dest.stream.getAudioTracks()[0] ?? null;
    } catch {
      return null;
    }
  }

  private drawFrame(): void {
    const { ctx } = this;
    const {
      translated,
      original,
      showOriginal,
      isListening,
      isSpeaking,
      isTranslating,
      dubbingEnabled,
      audioLevel,
      fontSize,
      sourceLabel,
    } = this.payload;

    const grad = ctx.createLinearGradient(0, 0, 0, CANVAS_HEIGHT);
    grad.addColorStop(0, '#09090b');
    grad.addColorStop(1, '#121218');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    ctx.strokeStyle = isSpeaking
      ? 'rgba(250, 204, 21, 0.6)'
      : isListening
        ? 'rgba(59, 130, 246, 0.5)'
        : 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, CANVAS_WIDTH - 4, CANVAS_HEIGHT - 4);

    const padX = 28;
    const headerY = 30;
    const pulse = isListening || isSpeaking ? 0.55 + 0.45 * Math.sin(this.tick * 0.45) : 0.4;

    ctx.beginPath();
    ctx.arc(padX + 7, headerY, 6, 0, Math.PI * 2);
    ctx.fillStyle = isSpeaking
      ? `rgba(250, 204, 21, ${pulse})`
      : isListening
        ? `rgba(34, 197, 94, ${pulse})`
        : 'rgba(113, 113, 122, 0.7)';
    ctx.fill();

    ctx.font = '600 18px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#d4d4d8';

    let statusText = 'PHỤ ĐỀ TRỰC TIẾP';
    if (isSpeaking) statusText = 'ĐANG LỒNG TIẾNG • LIVE';
    else if (isTranslating) statusText = 'ĐANG DỊCH THOẠI...';
    else if (isListening) statusText = dubbingEnabled ? 'NGHE & LỒNG TIẾNG' : 'PHỤ ĐỀ TRỰC TIẾP';

    ctx.fillText(sourceLabel ? `${statusText} • ${sourceLabel}` : statusText, padX + 22, headerY);

    for (let i = 0; i < 5; i++) {
      const wave =
        isListening || isSpeaking
          ? Math.max(
              0.2,
              Math.min(
                1,
                audioLevel * 1.6 +
                  (isSpeaking ? 0.45 : 0.18) * Math.abs(Math.sin(this.tick * 0.6 + i * 1.1))
              )
            )
          : 0.16;
      const barH = Math.round(6 + wave * 18);
      ctx.fillStyle = isSpeaking ? '#facc15' : isListening ? '#60a5fa' : '#52525b';
      ctx.fillRect(CANVAS_WIDTH - padX - 48 + i * 10, headerY - barH / 2, 5, barH);
    }

    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fillRect(padX, 54, CANVAS_WIDTH - padX * 2, 1.5);

    const maxTextWidth = CANVAS_WIDTH - padX * 2;
    let subTopY = 74;

    if (showOriginal && original.trim()) {
      ctx.font = '500 22px system-ui, -apple-system, sans-serif';
      ctx.fillStyle = '#a1a1aa';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      const origLine = this.wrapText(original.trim(), maxTextWidth, 1)[0] ?? '';
      ctx.fillText(origLine, CANVAS_WIDTH / 2, 66);
      subTopY = 104;
    }

    const mainFontPx = fontSize === 'lg' ? 44 : fontSize === 'sm' ? 32 : 38;
    const lineHeight = Math.round(mainFontPx * 1.28);
    ctx.font = `700 ${mainFontPx}px system-ui, -apple-system, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    const displayText = translated.trim() || 'Đang lắng nghe thoại từ phim...';
    const lines = this.wrapText(displayText, maxTextWidth, showOriginal && original.trim() ? 3 : 4);
    const bottomSafePadding = 46;
    const startY =
      subTopY +
      Math.max(
        0,
        Math.floor((CANVAS_HEIGHT - subTopY - bottomSafePadding - lines.length * lineHeight) / 2)
      );

    for (let i = 0; i < lines.length; i++) {
      const y = startY + i * lineHeight;
      ctx.lineWidth = 6;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.lineJoin = 'round';
      ctx.strokeText(lines[i], CANVAS_WIDTH / 2, y);
      ctx.fillStyle = isSpeaking || original.trim() ? '#fde047' : '#ffffff';
      ctx.fillText(lines[i], CANVAS_WIDTH / 2, y);
    }

    if (this.previewCanvas) {
      const pctx = this.previewCanvas.getContext('2d');
      if (pctx) {
        pctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);
        pctx.drawImage(this.canvas, 0, 0);
      }
    }
  }

  private wrapText(text: string, maxWidth: number, maxLines: number): string[] {
    const words = text.replace(/\s+/g, ' ').trim().split(' ');
    const lines: string[] = [];
    let current = '';

    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (this.ctx.measureText(test).width <= maxWidth) {
        current = test;
      } else {
        if (current) {
          lines.push(current);
          current = word;
        } else {
          lines.push(word);
          current = '';
        }
        if (lines.length === maxLines) break;
      }
    }
    if (current && lines.length < maxLines) lines.push(current);
    return lines;
  }

  private handleEnterPip = (): void => {
    this.startRenderLoop();
    this.emitState({ ...this.pipState, active: true, mode: 'video-pip', error: null });
  };

  private handleLeavePip = (): void => {
    this.releasePipStream();
    this.emitState({ ...this.pipState, active: false, mode: 'none' });
  };

  private handleWebKitModeChange = (): void => {
    const active = this.video?.webkitPresentationMode === 'picture-in-picture';
    if (active) this.startRenderLoop();
    else this.releasePipStream();
    this.emitState({ ...this.pipState, active, mode: active ? 'webkit-pip' : 'none' });
  };

  private detachVideoListeners(): void {
    if (!this.video) return;
    this.video.removeEventListener('enterpictureinpicture', this.handleEnterPip);
    this.video.removeEventListener('leavepictureinpicture', this.handleLeavePip);
    this.video.removeEventListener('webkitpresentationmodechanged', this.handleWebKitModeChange);
  }

  private emitState(next: PipState): void {
    this.pipState = next;
    this.onStateChange?.({ ...next });
  }
}
