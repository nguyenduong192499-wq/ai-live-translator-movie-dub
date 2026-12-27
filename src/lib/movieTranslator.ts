import {
  LANGUAGES,
  type ProviderCredentials,
  type TranslationProvider,
  type TranslationTone,
} from '@/types/translator';

export interface TranslateRequest {
  text: string;
  sourceLang: string;
  targetLang: string;
  provider: TranslationProvider;
  credentials: ProviderCredentials;
  tone?: TranslationTone;
}

interface ContextTurn {
  source: string;
  target: string;
}

const MAX_CONTEXT_TURNS = 3;
const MAX_CACHE_ENTRIES = 160;

const OFFLINE_PHRASEBOOK: Record<string, string> = {
  'hello': 'Xin chào',
  'hi': 'Chào bạn',
  'thank you': 'Cảm ơn',
  'thanks': 'Cảm ơn nhiều',
  'sorry': 'Xin lỗi',
  'wait': 'Đợi đã!',
  'wait a minute': 'Đợi một chút!',
  'stop': 'Dừng lại!',
  'run': 'Chạy mau!',
  'go': 'Đi thôi!',
  'let us go': 'Đi thôi nào!',
  "let's go": 'Đi thôi nào!',
  'watch out': 'Cẩn thận!',
  'be careful': 'Cẩn thận đấy!',
  'help me': 'Cứu tôi với!',
  'trust me': 'Tin tôi đi!',
  'i love you': 'Anh yêu em',
  'what happened': 'Chuyện gì đã xảy ra vậy?',
  'who are you': 'Bạn là ai?',
  'where are we': 'Chúng ta đang ở đâu đây?',
  'are you okay': 'Bạn có sao không?',
  'come with me': 'Đi theo tôi!',
  'stay here': 'Ở yên đây!',
  'get down': 'Cúi xuống!',
  'hurry up': 'Nhanh lên!',
};

/**
 * Multi-provider fast translator optimized for real-time movie dubbing & mobile PWA.
 *
 * Works out-of-the-box with ZERO API keys via CORS-friendly free translation chain
 * (Google GTX -> MyMemory -> Offline phrasebook), and automatically upgrades to
 * context-aware AI dubbing translation when Gemini / Groq / OpenAI keys are provided.
 */
export class MovieTranslator {
  private history: ContextTurn[] = [];
  private cache = new Map<string, string>();

  public resetContext(): void {
    this.history = [];
  }

  public async translate(req: TranslateRequest): Promise<{
    translated: string;
    latencyMs: number;
    engineLabel: string;
  }> {
    const clean = req.text.replace(/\s+/g, ' ').trim();
    if (!clean) {
      return { translated: '', latencyMs: 0, engineLabel: 'Empty' };
    }

    const tone = req.tone ?? 'movie';
    const cacheKey = `${req.provider}|${tone}|${req.sourceLang}|${req.targetLang}|${clean.toLowerCase()}`;
    const cached = this.cache.get(cacheKey);
    if (cached) {
      return { translated: cached, latencyMs: 1, engineLabel: 'Cache' };
    }

    const startedAt = performance.now();
    let translated = '';
    let engineLabel = 'Miễn phí';

    try {
      if (req.provider === 'offline') {
        translated = this.translateOffline(clean);
        engineLabel = 'Offline';
      } else if (req.provider === 'gemini' && req.credentials.geminiApiKey.trim()) {
        translated = await this.translateViaGemini(clean, req, tone);
        engineLabel = 'Gemini Flash';
      } else if (req.provider === 'groq' && req.credentials.groqApiKey.trim()) {
        translated = await this.translateViaOpenAiCompatible(
          'https://api.groq.com/openai/v1/chat/completions',
          req.credentials.groqApiKey.trim(),
          'llama-3.1-8b-instant',
          clean,
          req,
          tone
        );
        engineLabel = 'Groq Llama 3.1 Instant';
      } else if (req.provider === 'openai' && req.credentials.openaiApiKey.trim()) {
        translated = await this.translateViaOpenAiCompatible(
          'https://api.openai.com/v1/chat/completions',
          req.credentials.openaiApiKey.trim(),
          'gpt-4o-mini',
          clean,
          req,
          tone
        );
        engineLabel = 'GPT-4o-mini';
      } else {
        const freeRes = await this.translateFreeChain(clean, req.sourceLang, req.targetLang);
        translated = freeRes.translated;
        engineLabel = freeRes.engineLabel;
      }
    } catch {
      // Automatic resilient fallback to free chain so live movie dubbing never stalls
      const fallback = await this.translateFreeChain(clean, req.sourceLang, req.targetLang);
      translated = fallback.translated;
      engineLabel = fallback.engineLabel;
    }

    translated = this.cleanOutput(translated);
    const latencyMs = Math.round(performance.now() - startedAt);

    if (translated) {
      this.pushCache(cacheKey, translated);
      this.history.push({ source: clean, target: translated });
      if (this.history.length > MAX_CONTEXT_TURNS) {
        this.history.shift();
      }
    }

    return { translated, latencyMs, engineLabel };
  }

  private async translateFreeChain(
    text: string,
    sourceLang: string,
    targetLang: string
  ): Promise<{ translated: string; engineLabel: string }> {
    const sl = this.getGtCode(sourceLang);
    const tl = this.getGtCode(targetLang);

    // 1. Primary free CORS endpoint (fast, high accuracy for movies)
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(
        sl
      )}&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
      const res = await fetch(url);
      if (res.ok) {
        const data = (await res.json()) as unknown[];
        if (Array.isArray(data[0])) {
          const joined = (data[0] as unknown[])
            .map((part) => (Array.isArray(part) && typeof part[0] === 'string' ? part[0] : ''))
            .join('')
            .trim();
          if (joined) {
            return { translated: joined, engineLabel: 'Miễn phí Unlimited' };
          }
        }
      }
    } catch {
      // Fall through to MyMemory
    }

    // 2. Secondary free CORS endpoint (MyMemory)
    try {
      const mmUrl = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(
        text
      )}&langpair=${encodeURIComponent(sl)}|${encodeURIComponent(tl)}`;
      const res = await fetch(mmUrl);
      if (res.ok) {
        const data = (await res.json()) as {
          responseData?: { translatedText?: string };
        };
        const out = data.responseData?.translatedText?.trim();
        if (out) {
          return { translated: out, engineLabel: 'MyMemory Free' };
        }
      }
    } catch {
      // Fall through to offline phrasebook
    }

    return {
      translated: this.translateOffline(text),
      engineLabel: 'Offline',
    };
  }

  private translateOffline(text: string): string {
    const key = text.toLowerCase().replace(/[.!?]+$/g, '').trim();
    return OFFLINE_PHRASEBOOK[key] ?? text;
  }

  private buildSystemPrompt(
    sourceLang: string,
    targetLang: string,
    tone: TranslationTone
  ): string {
    const srcName = this.getLanguageName(sourceLang);
    const tgtName = this.getLanguageName(targetLang);

    if (tone === 'movie') {
      return [
        `Bạn là biên dịch viên lồng tiếng phim chuyên nghiệp từ ${srcName} sang ${tgtName}.`,
        'Quy tắc bắt buộc:',
        '1. Dịch tự nhiên như lời thoại phim thật, xưng hô đúng ngữ cảnh.',
        '2. Câu dịch NGẮN GỌN, dễ đọc lồng tiếng kịp nhịp phim.',
        '3. CHỈ trả về đúng câu dịch, không giải thích, không dấu ngoặc kép.',
      ].join('\n');
    }

    const toneLabel =
      tone === 'formal'
        ? 'trang trọng, lịch sự'
        : tone === 'casual'
          ? 'thân mật, gần gũi'
          : 'tự nhiên, trôi chảy';

    return `Dịch văn bản từ ${srcName} sang ${tgtName} với phong cách ${toneLabel}. Chỉ trả về bản dịch, không thêm lời giải thích.`;
  }

  private buildUserPrompt(text: string, tone: TranslationTone): string {
    if (tone !== 'movie' || this.history.length === 0) {
      return text;
    }
    const ctx = this.history
      .map((h) => `- Gốc: ${h.source} => Dịch: ${h.target}`)
      .join('\n');
    return `Ngữ cảnh câu trước:\n${ctx}\n\nThoại cần dịch ngay: ${text}`;
  }

  private async translateViaGemini(
    text: string,
    req: TranslateRequest,
    tone: TranslationTone
  ): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(
      req.credentials.geminiApiKey.trim()
    )}`;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: this.buildSystemPrompt(req.sourceLang, req.targetLang, tone) }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: this.buildUserPrompt(text, tone) }],
          },
        ],
        generationConfig: {
          temperature: 0.25,
          maxOutputTokens: 200,
        },
      }),
    });

    if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    return data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
  }

  private async translateViaOpenAiCompatible(
    url: string,
    apiKey: string,
    model: string,
    text: string,
    req: TranslateRequest,
    tone: TranslationTone
  ): Promise<string> {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.25,
        max_tokens: 200,
        messages: [
          {
            role: 'system',
            content: this.buildSystemPrompt(req.sourceLang, req.targetLang, tone),
          },
          {
            role: 'user',
            content: this.buildUserPrompt(text, tone),
          },
        ],
      }),
    });

    if (!res.ok) throw new Error(`API HTTP ${res.status}`);
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? '';
  }

  private cleanOutput(raw: string): string {
    return raw
      .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
      .replace(/^(Bản dịch|Dịch|Thoại dịch)\s*:\s*/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private pushCache(key: string, value: string): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest) this.cache.delete(oldest);
    }
    this.cache.set(key, value);
  }

  private getGtCode(code: string): string {
    return LANGUAGES.find((l) => l.code === code)?.gtCode ?? code.split('-')[0];
  }

  private getLanguageName(code: string): string {
    return LANGUAGES.find((l) => l.code === code)?.label ?? code;
  }
}
