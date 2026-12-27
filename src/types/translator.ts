export type TranslationProvider = 'free-auto' | 'gemini' | 'groq' | 'openai' | 'offline';

export type SttEngine = 'web-speech' | 'groq-whisper' | 'openai-whisper';

export type AudioMode = 'speaker-echo-guard' | 'earphone-continuous';

export type DubbingSourceMode = 'youtube-in-app' | 'screen-overlay' | 'local-video';

export type AppTab = 'movie' | 'translate' | 'voice' | 'settings';

export type TranslationTone = 'movie' | 'natural' | 'formal' | 'casual';

export interface LanguageOption {
  code: string;        // BCP-47 speech code, e.g. 'en-US'
  gtCode: string;      // Google Translate / ISO code, e.g. 'en', 'zh-CN', 'vi'
  whisperCode: string; // Whisper ISO-639-1 code
  label: string;
  flag: string;
}

export interface SubtitleCue {
  id: string;
  original: string;
  translated: string;
  isFinal: boolean;
  timestamp: number;
  latencyMs?: number;
  engineLabel?: string;
}

export interface ProviderCredentials {
  geminiApiKey: string;
  groqApiKey: string;
  openaiApiKey: string;
}

export interface MovieDubSettings {
  sourceLang: string;
  targetLang: string;
  provider: TranslationProvider;
  sttEngine: SttEngine;
  audioMode: AudioMode;
  dubbingEnabled: boolean;
  showOriginalInPip: boolean;
  autoCatchUpSpeed: boolean;
  interruptOldLine: boolean;
  speechRate: number;
  speechPitch: number;
  dubVolume: number;
  duckingVolume: number;
  voiceURI: string;
  useOpenAiTts: boolean;
  openAiVoice: 'alloy' | 'echo' | 'fable' | 'onyx' | 'nova' | 'shimmer';
  pipFontSize: 'sm' | 'md' | 'lg';
}

export interface PipState {
  supported: boolean;
  active: boolean;
  mode: 'none' | 'video-pip' | 'webkit-pip';
  error: string | null;
}

export interface MovieDubStatus {
  isListening: boolean;
  isTranslating: boolean;
  isSpeaking: boolean;
  queueLength: number;
  audioLevel: number;
  echoMuted: boolean;
  error: string | null;
  wakeLockActive: boolean;
}

export interface HistoryItem {
  id: string;
  sourceLang: string;
  targetLang: string;
  original: string;
  translated: string;
  timestamp: number;
  favorite?: boolean;
}

export const LANGUAGES: LanguageOption[] = [
  { code: 'en-US', gtCode: 'en', whisperCode: 'en', label: 'Tiếng Anh (US/UK)', flag: '🇺🇸' },
  { code: 'vi-VN', gtCode: 'vi', whisperCode: 'vi', label: 'Tiếng Việt', flag: '🇻🇳' },
  { code: 'zh-CN', gtCode: 'zh-CN', whisperCode: 'zh', label: 'Tiếng Trung (Phổ thông)', flag: '🇨🇳' },
  { code: 'zh-TW', gtCode: 'zh-TW', whisperCode: 'zh', label: 'Tiếng Trung (Phồn thể)', flag: '🇹🇼' },
  { code: 'zh-HK', gtCode: 'zh-TW', whisperCode: 'zh', label: 'Tiếng Quảng Đông', flag: '🇭🇰' },
  { code: 'ko-KR', gtCode: 'ko', whisperCode: 'ko', label: 'Tiếng Hàn', flag: '🇰🇷' },
  { code: 'ja-JP', gtCode: 'ja', whisperCode: 'ja', label: 'Tiếng Nhật', flag: '🇯🇵' },
  { code: 'th-TH', gtCode: 'th', whisperCode: 'th', label: 'Tiếng Thái', flag: '🇹🇭' },
  { code: 'fr-FR', gtCode: 'fr', whisperCode: 'fr', label: 'Tiếng Pháp', flag: '🇫🇷' },
  { code: 'es-ES', gtCode: 'es', whisperCode: 'es', label: 'Tiếng Tây Ban Nha', flag: '🇪🇸' },
  { code: 'de-DE', gtCode: 'de', whisperCode: 'de', label: 'Tiếng Đức', flag: '🇩🇪' },
  { code: 'ru-RU', gtCode: 'ru', whisperCode: 'ru', label: 'Tiếng Nga', flag: '🇷🇺' },
  { code: 'hi-IN', gtCode: 'hi', whisperCode: 'hi', label: 'Tiếng Hindi', flag: '🇮🇳' },
  { code: 'id-ID', gtCode: 'id', whisperCode: 'id', label: 'Tiếng Indonesia', flag: '🇮🇩' },
  { code: 'it-IT', gtCode: 'it', whisperCode: 'it', label: 'Tiếng Ý', flag: '🇮🇹' },
  { code: 'pt-BR', gtCode: 'pt', whisperCode: 'pt', label: 'Tiếng Bồ Đào Nha', flag: '🇧🇷' },
  { code: 'ar-SA', gtCode: 'ar', whisperCode: 'ar', label: 'Tiếng Ả Rập', flag: '🇸🇦' },
];

export const DEFAULT_CREDENTIALS: ProviderCredentials = {
  geminiApiKey: '',
  groqApiKey: '',
  openaiApiKey: '',
};

export const DEFAULT_MOVIE_DUB_SETTINGS: MovieDubSettings = {
  sourceLang: 'en-US',
  targetLang: 'vi-VN',
  provider: 'free-auto',
  sttEngine: 'web-speech',
  audioMode: 'speaker-echo-guard',
  dubbingEnabled: true,
  showOriginalInPip: true,
  autoCatchUpSpeed: true,
  interruptOldLine: false,
  speechRate: 1.15,
  speechPitch: 1.0,
  dubVolume: 1.0,
  duckingVolume: 0.2,
  voiceURI: '',
  useOpenAiTts: false,
  openAiVoice: 'nova',
  pipFontSize: 'md',
};
