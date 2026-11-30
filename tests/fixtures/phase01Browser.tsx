import React from "react";
import { createRoot } from "react-dom/client";
import { apiClient, type Session } from "../../frontend/src/app/api";
import { ChatWindow, type ChatApiClient } from "../../frontend/src/features/chat/ChatWindow";

import { AdultClassifiedPreviews } from "../../frontend/src/app/AdultLibrary";
import { Router } from "../../frontend/src/app/Router";
import { App } from "../../frontend/src/app/App";
import { disablePush } from "../../frontend/src/app/pushNotifications";

const root = createRoot(document.getElementById("root")!);
const state = {
  uploads: 0, sends: 0, stops: 0,
  unmount: () => root.render(null),
  mountPreviews: () => root.render(<AdultClassifiedPreviews api={apiClient("/fixture")} token="fixture-member" />),
  async checkPushLogout() {
    let unsubscribed = false;
    Object.defineProperty(navigator.serviceWorker, "getRegistration", {
      configurable: true, value: async () => ({
        pushManager: { getSubscription: async () => ({
          endpoint: "https://example.com/fixture",
          unsubscribe: async () => { unsubscribed = true; return true; }
        }) }
      })
    });
    const api = { memberRequest: async () => { throw new Error("Fixture persistence failure"); } } as unknown as ReturnType<typeof apiClient>;
    await disablePush(api, { sessionToken: "fixture" } as Session).catch(() => {});
    if (!unsubscribed) throw new Error("Expected browser push subscription to be removed.");
  },
  async checkVenueExpiry() {
    const clock = Date.now;
    let now = clock();
    Date.now = () => now;
    try {
      const local = apiClient("__local__");
      const { session } = await local.createGuest();
      await local.verifyAge(session.sessionToken, 25, true);
      const create = (name: string) => local.createCruisingSpot(session.sessionToken, { name, address: "Fixture address", description: "Fixture venue" });
      const [{ spot: a }, { spot: b }] = await Promise.all([create("Fixture A"), create("Fixture B")]);
      await local.checkInCruisingSpot(session.sessionToken, a.spotId);
      await local.checkInCruisingSpot(session.sessionToken, a.spotId);
      const count = async (id: string) => (await local.listCruisingSpots()).spots.find(spot => spot.spotId === id)?.checkInCount;
      if (await count(a.spotId) !== 1) throw new Error("Duplicate check-in affected the count.");
      now += 60 * 60 * 1000;
      if (await count(a.spotId) !== 0) throw new Error("Expired check-in stayed visible before another venue write.");
      await local.checkInCruisingSpot(session.sessionToken, b.spotId);
      if (await count(a.spotId) !== 0 || await count(b.spotId) !== 1) throw new Error("Venue counts disagree after cross-venue pruning.");
    } finally { Date.now = clock; }
  },
  async checkLocalStorage() {
    const key = "reddoor_local_state_v1";
    localStorage.setItem(key, JSON.stringify({
      presenceByKey: { legacy: { lat: 40.123456, lng: -70.123456 } },
      messages: [{ chatKind: "cruise", createdAtMs: 1, text: "expired" }]
    }));
    const local = apiClient("__local__");
    const { session } = await local.createGuest();
    await local.updatePresence(session.sessionToken, 49.282734, -123.120735);
    await local.setMode(session.sessionToken, "cruise");
    const stored = JSON.parse(localStorage.getItem(key)!);
    if (Object.keys(stored.presenceByKey).length || stored.messages.length) {
      throw new Error("Expected presence coordinates and expired cruise messages to be absent from durable storage.");
    }
  }
};
Object.assign(window, { phase01: state });

class FixtureRecorder {
  state = "inactive";
  mimeType = "video/webm";
  onstop: (() => void) | null = null;
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  start() {
    this.state = "recording";
    this.ondataavailable?.({ data: new Blob(["fixture"]) });
  }
  stop() {
    this.state = "inactive";
    this.onstop?.();
  }
}
Object.defineProperty(navigator.mediaDevices, "getUserMedia", {
  configurable: true, value: async () => ({ getTracks: () => [{ stop: () => { state.stops++; } }] })
});
Object.assign(window, { MediaRecorder: FixtureRecorder });

const client: ChatApiClient = {
  async initiateMediaUpload() { state.uploads++; return { objectKey: "fixture", uploadUrl: "/fixture" }; },
  async uploadToSignedUrl() {},
  async getMediaUrl() { return ""; },
  async sendMessage(chatKind, toKey, text, media) {
    state.sends++;
    return { messageId: "fixture", chatId: "fixture", chatKind, fromKey: "user:a", toKey, text, media, createdAtMs: 1 };
  }
};
const query = new URLSearchParams(location.search);
const surface = query.get("surface");
if (surface === "ads" || surface === "discover") {
  const session: Session = { sessionToken: "fixture-surface", userId: "viewer", userType: "registered",
    ageVerified: true, mode: "cruise", tier: "premium", role: "user", hybridOptIn: false,
    expiresAtMs: Date.now() + 60_000, freePlus: true };
  root.render(<Router api={apiClient("/fixture")} session={session} setSession={() => {}}
    settings={{ defaultCenterLat: 49.28, defaultCenterLng: -123.12 }} activeTab={surface} setActiveTab={() => {}}
    discoverScreen="chat" discoverFilter={query.has("all") ? "all" : "online"} busy={false} setBusy={() => {}}
    setLastError={() => {}} />);
} else if (query.has("authFixture")) {
  root.render(<App />);
} else {
  root.render(<ChatWindow chatKind="cruise" currentUserKey="user:a" peerKey="user:b"
  messages={[]} client={client} title="Fixture conversation" />);
}
