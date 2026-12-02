type StoredValue = string | null;

class MemoryStorage {
  private readonly values = new Map<string, string>();
  getItem(key: string): StoredValue { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, String(value)); }
  removeItem(key: string): void { this.values.delete(key); }
  clear(): void { this.values.clear(); }
  key(index: number): string | null { return Array.from(this.values.keys())[index] ?? null; }
  get length(): number { return this.values.size; }
}

function loadApi() {
  jest.resetModules();
  return require("../frontend/src/app/api") as typeof import("../frontend/src/app/api");
}

function profile(displayName: string) {
  return { ageDeclaration: true, displayName, age: 30, stats: {} };
}

type DemoApi = ReturnType<typeof import("../frontend/src/app/api").apiClient>;

async function registered(api: DemoApi, email: string, displayName: string) {
  await api.register(email, "Strong-Test123!", "+15555551234", profile(displayName));
  return (await api.login(email, "Strong-Test123!")).session;
}

beforeEach(() => {
  (globalThis as unknown as { localStorage: Storage }).localStorage = new MemoryStorage() as unknown as Storage;
  (globalThis as unknown as { sessionStorage: Storage }).sessionStorage = new MemoryStorage() as unknown as Storage;
  (globalThis as unknown as { FileReader: typeof FileReader }).FileReader = class {
    result: string | ArrayBuffer | null = null;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    readAsDataURL(blob: Blob) {
      void blob.arrayBuffer().then(bytes => {
        const encoded = Buffer.from(bytes).toString("base64");
        this.result = `data:${blob.type || "application/octet-stream"};base64,${encoded}`;
        this.onload?.();
      }).catch(() => this.onerror?.());
    }
  } as unknown as typeof FileReader;
});

describe("Phase 09 browser-local demo contract", () => {
  it("completes owner private uploads and keeps them in the private album", async () => {
    const { apiClient, uploadToLocalSignedUrl } = loadApi();
    const api = apiClient("__local__");
    const session = await registered(api, "private-owner@example.invalid", "Private Owner");

    const upload = await api.initiateMediaUpload(session.sessionToken, {
      kind: "photo_private", mimeType: "image/png", sizeBytes: 4
    });
    expect(await uploadToLocalSignedUrl(upload.uploadUrl, new Blob(["demo"]), "image/png")).toBe(true);
    await expect(api.completeMediaUpload(session.sessionToken, upload.mediaId)).resolves.toMatchObject({
      media: { mediaId: upload.mediaId, kind: "photo_private", uploaded: true }
    });
    await api.savePlusPreferences(session.sessionToken, { privateMediaIds: [upload.mediaId] });
    await expect(api.getPrivateAlbum(session.sessionToken, session.userId!)).resolves.toMatchObject({
      photos: [{ mediaId: upload.mediaId }]
    });
  });

  it("persists bans, blocks login and invalidates existing sessions until unbanned", async () => {
    const { apiClient } = loadApi();
    const api = apiClient("__local__");
    const admin = await registered(api, "admin@robbiecalvin.com", "Demo Admin");
    const user = await registered(api, "banned-user@example.invalid", "Banned User");

    await expect(api.adminBanUser(admin.sessionToken, user.userId!, "policy violation")).resolves.toEqual({
      user: expect.objectContaining({ id: user.userId, bannedReason: "policy violation" })
    });
    const listed = await api.adminListUsers(admin.sessionToken);
    expect(listed.users.some(row => row.id === user.userId && typeof row.bannedAtMs === "number" && row.bannedReason === "policy violation")).toBe(true);
    await expect(api.login("banned-user@example.invalid", "Strong-Test123!")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await expect(api.getSession(user.sessionToken)).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });

    await expect(api.adminUnbanUser(admin.sessionToken, user.userId!)).resolves.toEqual({
      user: { id: user.userId, bannedAtMs: null, bannedReason: null }
    });
    await expect(api.login("banned-user@example.invalid", "Strong-Test123!")).resolves.toMatchObject({ session: { userId: user.userId } });
  });

  it("derives local Plus access from the account and expires saved sessions", async () => {
    const { apiClient } = loadApi();
    const api = apiClient("__local__");
    const session = await registered(api, "free-tier@example.invalid", "Free Tier");
    expect(session.freePlus).toBe(false);
    await expect(api.getPlus(session.sessionToken)).resolves.toMatchObject({ active: false, limits: { favorites: 20, pins: 3 } });

    const raw = JSON.parse(localStorage.getItem("reddoor_local_state_v1")!);
    raw.sessionsByToken[session.sessionToken].expiresAtMs = Date.now() - 1;
    localStorage.setItem("reddoor_local_state_v1", JSON.stringify(raw));
    const auth = JSON.parse(localStorage.getItem("reddoor_local_auth_state_v1")!);
    auth.sessionsByToken[session.sessionToken].expiresAtMs = Date.now() - 1;
    localStorage.setItem("reddoor_local_auth_state_v1", JSON.stringify(auth));
    sessionStorage.setItem("reddoor_local_auth_state_v1", JSON.stringify(auth));
    const refreshed = loadApi().apiClient("__local__");
    await expect(refreshed.getSession(session.sessionToken)).rejects.toMatchObject({ code: "SESSION_NOT_FOUND" });
  });

  it("hides rejected demo public postings and submissions", async () => {
    const { apiClient } = loadApi();
    const api = apiClient("__local__");
    const admin = await registered(api, "admin@robbiecalvin.com", "Demo Admin");
    const author = await registered(api, "author@example.invalid", "Demo Author");
    const posting = await api.createPublicPosting(author.sessionToken, {
      type: "event", title: "Demo event", body: "Demo details", eventStartAtMs: Date.now() + 3_600_000,
      lat: 49.28, lng: -123.12, locationInstructions: "Meet at the entrance", groupDetails: "A synthetic event"
    });
    const submission = await api.createSubmission(author.sessionToken, { title: "Demo story", body: "Synthetic story" });

    await api.adminRejectPublicPosting(admin.sessionToken, posting.posting.postingId, "rejected in fixture");
    await api.adminRejectSubmission(admin.sessionToken, submission.submission.submissionId, "rejected in fixture");
    expect((await api.listPublicPostings("event")).postings.some(row => row.postingId === posting.posting.postingId)).toBe(false);
    expect((await api.listSubmissions()).submissions.some(row => row.submissionId === submission.submission.submissionId)).toBe(false);
    expect((await api.adminListPublicPostings(admin.sessionToken)).postings.some(row => row.postingId === posting.posting.postingId)).toBe(true);
    expect((await api.adminListSubmissions(admin.sessionToken)).submissions.some(row => row.submissionId === submission.submission.submissionId)).toBe(true);
  });

  it("saves the supplied registration profile and shares early-access validation", async () => {
    const { apiClient } = loadApi();
    const api = apiClient("__local__");
    await api.register("profile@example.invalid", "Strong-Test123!", "+15555551234", {
      ...profile("Saved Profile"), stats: { heightInches: 72 }
    });
    const session = (await api.login("profile@example.invalid", "Strong-Test123!")).session;
    await expect(api.getMyProfile(session.sessionToken)).resolves.toMatchObject({
      profile: { displayName: "Saved Profile", age: 30, stats: { heightInches: 72 } }
    });
    await expect(api.requestEarlyAccessSignup("R", "invalid")).rejects.toMatchObject({
      code: "INVALID_INPUT", message: "Enter your name using 2-80 characters."
    });
    await expect(api.requestEarlyAccessSignup("Demo Member", "demo@example.invalid")).resolves.toEqual({ accepted: true });
  });

  it("migrates a legacy plaintext demo password on the first successful login", async () => {
    const { apiClient } = loadApi();
    const api = apiClient("__local__");
    await api.register("legacy-demo@example.invalid", "Strong-Test123!", "+15555551234", profile("Legacy Demo"));
    const stateKey = "reddoor_local_state_v1";
    const authKey = "reddoor_local_auth_state_v1";
    const state = JSON.parse(localStorage.getItem(stateKey)!);
    const auth = JSON.parse(localStorage.getItem(authKey)!);
    const userId = auth.userIdByEmail["legacy-demo@example.invalid"] as string;
    const legacy = { ...auth.usersById[userId], password: "Legacy-Plaintext123!", passwordHash: "legacy-hash" };
    state.usersById[userId] = legacy;
    auth.usersById[userId] = legacy;
    localStorage.setItem(stateKey, JSON.stringify(state));
    localStorage.setItem(authKey, JSON.stringify(auth));
    sessionStorage.setItem(authKey, JSON.stringify(auth));

    const refreshed = loadApi().apiClient("__local__");
    await expect(refreshed.login("legacy-demo@example.invalid", "Legacy-Plaintext123!")).resolves.toMatchObject({ session: { userId } });
    for (const raw of [localStorage.getItem(stateKey), localStorage.getItem(authKey), sessionStorage.getItem(authKey)]) {
      expect(raw).not.toContain("Legacy-Plaintext123!");
      expect(raw).not.toMatch(/"password"\s*:/);
    }
  });

  it("rejects stale tab writes without overwriting newer durable state, then permits a retry", async () => {
    const { apiClient } = loadApi();
    const api = apiClient("__local__");
    const session = await registered(api, "stale-tab@example.invalid", "Stale Tab");
    const key = "reddoor_local_state_v1";
    const durable = JSON.parse(localStorage.getItem(key)!);
    const externalRevision = Number(durable.__revision ?? 0) + 1;
    durable.__revision = externalRevision;
    durable.messages = [...(durable.messages ?? []), {
      messageId: "external-message", chatKind: "date", fromKey: "user:external", toKey: "user:other",
      text: "external writer", createdAtMs: Date.now()
    }];
    localStorage.setItem(key, JSON.stringify(durable));

    await expect(api.setMode(session.sessionToken, "cruise")).rejects.toMatchObject({ code: "LOCAL_STATE_CONFLICT" });
    const afterConflict = JSON.parse(localStorage.getItem(key)!);
    expect(afterConflict.__revision).toBe(externalRevision);
    expect(afterConflict.messages.some((message: { messageId: string }) => message.messageId === "external-message")).toBe(true);
    await expect(api.setMode(session.sessionToken, "cruise")).resolves.toMatchObject({ session: { mode: "cruise" } });
  });

  it("exposes the same method contract in local and remote modes", () => {
    const { apiClient } = loadApi();
    const local = apiClient("__local__");
    const remote = apiClient("/fixture");
    expect(Object.keys(local).sort()).toEqual(Object.keys(remote).sort());
  });
});
