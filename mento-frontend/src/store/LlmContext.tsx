import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from '../api/client';
import type { LlmSettings } from '../api/types';
import { useApp } from './AppContext';
import { USE_MOCK } from '../api/http';

interface LlmState {
  settings: LlmSettings | null;
  isAdmin: boolean;
  /** chat model is usable by the Agent */
  chatReady: boolean;
  /** composer enabled: the mock needs a chat model; the server decides itself (409 LLM_NOT_CONFIGURED, or its built-in answers) */
  canChat: boolean;
  reload: () => Promise<LlmSettings>;
  replace: (s: LlmSettings) => void;
}

const Ctx = createContext<LlmState | null>(null);

/** Workspace LLM settings (no raw keys ever live here). Shared by 설정 > LLM and the Agent panel. */
export function LlmProvider({ children }: { children: ReactNode }) {
  const { me } = useApp();
  const isAdmin = me?.workspaceRole === 'admin';
  const [settings, setSettings] = useState<LlmSettings | null>(null);

  const reload = useCallback(async () => {
    const s = await api.getLlmSettings(isAdmin);
    setSettings(s);
    return s;
  }, [isAdmin]);

  useEffect(() => {
    if (me) reload();
  }, [me, reload]);

  const chatReady = !!settings?.chat.baseUrl && !!settings.chat.model;
  const canChat = USE_MOCK ? chatReady : !!settings;
  return <Ctx.Provider value={{ settings, isAdmin, chatReady, canChat, reload, replace: setSettings }}>{children}</Ctx.Provider>;
}

export function useLlm() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLlm outside LlmProvider');
  return v;
}
