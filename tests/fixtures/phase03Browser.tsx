import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../frontend/src/app/App";
import { apiClient, type Session } from "../../frontend/src/app/api";
import { GoogleSignInButton } from "../../frontend/src/app/GoogleSignInButton";
import { PasswordRecovery } from "../../frontend/src/app/PasswordRecovery";
import { Router } from "../../frontend/src/app/Router";
import { useLiveInbox } from "../../frontend/src/app/useLiveInbox";

const root = createRoot(document.getElementById("root")!);
const api = apiClient("/fixture");
const session: Session = { sessionToken: "fixture", userId: "fixture", userType: "registered",
  ageVerified: true, mode: "cruise", tier: "free", role: "admin", hybridOptIn: false,
  expiresAtMs: Date.now() + 60_000, freePlus: true };
let finishReset: (() => void) | undefined;
const fixture = {
  resetCompleted: 0,
  resetPending: false,
  finishReset: () => finishReset?.(),
  mountRecovery: () => root.render(<PasswordRecovery
    api={{ ...api, confirmPasswordReset: () => new Promise(resolve => {
      fixture.resetPending = true;
      finishReset = () => resolve({ ok: true });
    }) }} token="fixture-token" onClose={() => root.render(null)} onComplete={() => { fixture.resetCompleted++; }} />),
  mountGoogle: () => root.render(<GoogleSignInButton api={api} disabled={false} onCredential={() => false} />),
  mountAdmin: () => root.render(<Router api={api} session={session} setSession={() => {}}
    settings={{ defaultCenterLat: 49.28, defaultCenterLng: -123.12 }} activeTab="settings" setActiveTab={() => {}}
    discoverScreen="chat" discoverFilter="online" busy={false} setBusy={() => {}} setLastError={() => {}} />),
  mountLive: () => root.render(<Live />),
  mountApp: () => root.render(<App />)
};
function Live() {
  return <output>{useLiveInbox(session, "/fixture")}</output>;
}
Object.assign(window, { phase03: fixture });
