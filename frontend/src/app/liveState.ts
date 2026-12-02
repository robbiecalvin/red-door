import { createContext, useEffect, useState } from "react";
import type { apiClient, Session } from "./api";

export type Broadcast = { id: string; hostId: string; label: string; live: boolean };
export type LiveState = { enabled: boolean; broadcasts: Broadcast[]; error?: string };
const disabled: LiveState = { enabled: false, broadcasts: [] };
export const LiveContext = createContext(disabled);

export function useLiveState(api: ReturnType<typeof apiClient>, session: Session | null, needed = true) {
  const token = session?.userId && session.ageVerified ? session.sessionToken : "";
  const [result, setResult] = useState({ token: "", state: disabled });

  useEffect(() => {
    if (!token || !needed) {
      setResult({ token: "", state: disabled });
      return;
    }
    let active = true;
    let timer: number;
    async function refresh() {
      try {
        const state = await api.memberRequest<LiveState>(token, "/live");
        if (!active) return;
        setResult({ token, state });
        if (state.enabled) timer = window.setTimeout(() => void refresh(), 5000);
      } catch {
        if (active) {
          setResult({ token, state: { ...disabled, error: "Live service is temporarily unavailable." } });
          timer = window.setTimeout(() => void refresh(), 30_000);
        }
      }
    }
    void refresh();
    return () => { active = false; window.clearTimeout(timer); };
  }, [api, token, needed]);

  return token && result.token === token ? result.state : disabled;
}
