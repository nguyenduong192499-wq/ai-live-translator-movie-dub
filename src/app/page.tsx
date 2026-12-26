'use client';

import React, { useEffect, useState } from 'react';
import { Film, Languages, Mic, Settings } from 'lucide-react';
import { MovieDubTab } from '@/components/MovieDubTab';
import { SettingsTab } from '@/components/SettingsTab';
import { TextTranslateTab } from '@/components/TextTranslateTab';
import { VoiceConversationTab } from '@/components/VoiceConversationTab';
import {
  DEFAULT_CREDENTIALS,
  type AppTab,
  type HistoryItem,
  type ProviderCredentials,
} from '@/types/translator';

const CREDS_KEY = 'ai_movie_dub_creds_v1';
const HISTORY_KEY = 'ai_movie_dub_history_v1';

export default function HomePage() {
  const [activeTab, setActiveTab] = useState<AppTab>('movie');
  const [credentials, setCredentials] = useState<ProviderCredentials>(DEFAULT_CREDENTIALS);
  const [history, setHistory] = useState<HistoryItem[]>([]);

  // Register PWA Service Worker + load saved keys & history
  useEffect(() => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => undefined);
    }
    try {
      const savedCreds = window.localStorage.getItem(CREDS_KEY);
      if (savedCreds) {
        setCredentials({ ...DEFAULT_CREDENTIALS, ...JSON.parse(savedCreds) });
      }
      const savedHist = window.localStorage.getItem(HISTORY_KEY);
      if (savedHist) {
        setHistory(JSON.parse(savedHist));
      }
    } catch {
      // Ignore
    }
  }, []);

  const handleChangeCredentials = (next: ProviderCredentials) => {
    setCredentials(next);
    try {
      window.localStorage.setItem(CREDS_KEY, JSON.stringify(next));
    } catch {
      // Ignore
    }
  };

  const handleSaveHistory = (item: HistoryItem) => {
    setHistory((prev) => {
      const updated = [item, ...prev].slice(0, 60);
      try {
        window.localStorage.setItem(HISTORY_KEY, JSON.stringify(updated));
      } catch {
        // Ignore
      }
      return updated;
    });
  };

  const handleClearHistory = () => {
    setHistory([]);
    try {
      window.localStorage.removeItem(HISTORY_KEY);
    } catch {
      // Ignore
    }
  };

  return (
    <div className="min-h-screen bg-black text-white pb-24">
      {/* Top App Bar */}
      <header className="sticky top-0 z-30 border-b border-zinc-800/80 bg-black/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-amber-400 to-orange-500 text-black shadow-lg shadow-amber-500/20">
              <Film className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-1.5">
                <h1 className="text-base font-extrabold tracking-tight">
                  Trình dịch AI
                </h1>
                <span className="rounded-full border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                  Lồng Phim PiP
                </span>
              </div>
              <p className="text-[11px] text-zinc-400">
                Android &amp; iPhone • Phụ đề nổi &amp; Lồng tiếng trực tiếp
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className={`rounded-xl border p-2 transition ${
              activeTab === 'settings'
                ? 'border-amber-400/60 bg-amber-400/15 text-amber-300'
                : 'border-zinc-800 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
            }`}
            aria-label="Cài đặt"
          >
            <Settings className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-xl px-4 pt-4">
        {activeTab === 'movie' && (
          <MovieDubTab
            credentials={credentials}
            onSaveGroqKey={(key) =>
              handleChangeCredentials({ ...credentials, groqApiKey: key.trim() })
            }
          />
        )}
        {activeTab === 'translate' && (
          <TextTranslateTab
            credentials={credentials}
            onSaveHistory={handleSaveHistory}
          />
        )}
        {activeTab === 'voice' && (
          <VoiceConversationTab credentials={credentials} />
        )}
        {activeTab === 'settings' && (
          <SettingsTab
            credentials={credentials}
            onChangeCredentials={handleChangeCredentials}
            history={history}
            onClearHistory={handleClearHistory}
          />
        )}
      </main>

      {/* Mobile Bottom Navigation */}
      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-zinc-800 bg-black/95 backdrop-blur-md">
        <div className="mx-auto grid max-w-xl grid-cols-4 px-2 py-1.5">
          {[
            { id: 'movie' as const, label: 'Lồng Phim', icon: Film },
            { id: 'translate' as const, label: 'Dịch AI', icon: Languages },
            { id: 'voice' as const, label: 'Hội Thoại', icon: Mic },
            { id: 'settings' as const, label: 'Cài Đặt', icon: Settings },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 text-[11px] font-semibold transition ${
                  active
                    ? tab.id === 'movie'
                      ? 'text-amber-400'
                      : 'text-blue-400'
                    : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
