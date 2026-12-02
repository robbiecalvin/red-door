import express from "express";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCommunityRepository } from "../backend/src/repositories/communityRepository";
import { installGrowthRoutes } from "../backend/src/routes/growthRoutes";
import { createAuthService } from "../backend/src/services/authService";
import { createReferralLedger } from "../backend/src/services/referralLedger";

it("retries the same unsubscribe after its first persistence failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "marketing-opt-out-"));
  let repository = await createCommunityRepository(null, join(directory, "community.json"));
  const authOptions = { jwtSecret: "consent-fixture", userStoreFilePath: join(directory, "users.json") };
  let auth = createAuthService(authOptions);
  const member = auth.adminCreateUser("consent@example.com", "Fixture-pass123!", null, "registered", "free", "user");
  if (!member.ok) throw new Error("Expected a fixture account.");
  const token = "a".repeat(64);
  auth.updatePlus(member.value.id, { plusData: { marketing: { enabled: true, token, history: [] } } });
  const persist = jest.fn().mockResolvedValue(undefined);
  const app = express();
  const stop = installGrowthRoutes(app, {
    get auth() { return auth; }, get repository() { return repository; }, ledger: createReferralLedger(repository), persist,
    member: () => ({ user: auth.getUser(member.value.id)! }), admin: () => null, displayName: async () => undefined,
    analytics: () => ({ enabled: false, daily: [] }), notify: () => {}
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/email/unsubscribe/${token}`;
    const request = () => fetch(url, { method: "POST", headers: { connection: "close" } });
    const obstructed = authOptions.userStoreFilePath + ".tmp";
    await mkdir(obstructed);
    for (let attempt = 0; attempt < 2; attempt++) {
      const failed = await request();
      expect(failed.status).toBe(503);
      expect(await failed.json()).toMatchObject({ code: "STORAGE_ERROR" });
      expect(auth.getUser(member.value.id)?.plusData?.marketing?.enabled).toBe(false);
    }
    expect(persist).not.toHaveBeenCalled();
    auth = createAuthService(authOptions);
    repository = await createCommunityRepository(null, join(directory, "community.json"));
    expect(auth.getUser(member.value.id)?.plusData?.marketing?.enabled).toBe(true);
    const preference = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/account/marketing`, { headers: { connection: "close" } });
    expect(await preference.json()).toEqual({ enabled: false });
    await rm(obstructed, { recursive: true });
    const retried = await request();
    expect(retried.status).toBe(200);
    expect(await retried.text()).toContain("unsubscribed");
    expect(persist).toHaveBeenCalledTimes(1);
    expect(createAuthService(authOptions).getUser(member.value.id)?.plusData?.marketing?.enabled).toBe(false);
    expect((await request()).status).toBe(200);
    expect(auth.getUser(member.value.id)?.plusData?.marketing).toMatchObject({ enabled: false, history: [{ enabled: false }] });
  } finally {
    stop();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([false, true])("retries suppression failures without duplicating sends (release write failure: %s)", async failsRelease => {
  const directory = await mkdtemp(join(tmpdir(), "marketing-audience-"));
  const env = ["MARKETING_SEND_ENABLED", "MARKETING_FROM", "MARKETING_CONTACT_ADDRESS", "MARKETING_PUBLIC_API_URL"] as const;
  const previous = env.map(key => process.env[key]);
  Object.assign(process.env, { MARKETING_SEND_ENABLED: "true", MARKETING_FROM: "fixture@example.invalid",
    MARKETING_CONTACT_ADDRESS: "Fixture address", MARKETING_PUBLIC_API_URL: "https://example.invalid" });
  jest.useFakeTimers();
  const stops: Array<() => void> = [];
  try {
    const repository = await createCommunityRepository(null, join(directory, "community.json"));
    const auth = createAuthService({ jwtSecret: "fixture", initialState: { users: [], sessions: [] } });
    const member = auth.adminCreateUser("audience@example.invalid", "Fixture-pass123!", null, "registered", "free", "user");
    if (!member.ok) throw new Error("Expected fixture account.");
    auth.updatePlus(member.value.id, { plusData: { marketing: { enabled: true, token: "a".repeat(64), history: [] } } });
    await repository.update(state => { state.settings.marketingCampaigns = [
      { id: "first", subject: "Fixture", body: "Fixture", segment: "all", status: "scheduled", atMs: 0, deliveries: {} },
      { id: "second", subject: "Later", body: "Fixture", segment: "all", status: "scheduled", atMs: 0, deliveries: {} }
    ]; });
    let checks = 0;
    let rejectRelease = false;
    const wrapped = { ...repository,
      async readSetting<T>(key: string) {
        if (key === "pendingMarketingOptOuts" && ++checks === 2) {
          rejectRelease = failsRelease;
          throw new Error("Fixture suppression unavailable.");
        }
        return repository.readSetting<T>(key);
      },
      update: ((change: Parameters<typeof repository.update>[0]) => {
        if (rejectRelease) { rejectRelease = false; return Promise.reject(new Error("Fixture release failure.")); }
        return repository.update(change);
      }) as typeof repository.update
    };
    const send = jest.fn().mockRejectedValueOnce(new Error("Fixture uncertain provider acceptance.")).mockResolvedValue(undefined);
    const install = () => installGrowthRoutes(express(), {
      auth, repository: wrapped, ledger: createReferralLedger(repository), persist: async () => {}, member: () => null,
      admin: () => null, displayName: async () => undefined, analytics: () => ({ enabled: false, daily: [] }),
      notify: () => {}, send
    });
    const rows = () => repository.readSetting<Array<{status: string; deliveries: Record<string, string>; suppressionChecks?: Record<string, string>}>>("marketingCampaigns");
    const diagnostic = jest.spyOn(console, "error").mockImplementation(() => {});
    stops.push(install());
    await jest.advanceTimersByTimeAsync(15_000);
    expect(send).not.toHaveBeenCalled();
    const failed = (await rows())![0];
    expect(failed.deliveries).toEqual({});
    expect(Boolean(failed.suppressionChecks?.[member.value.id])).toBe(failsRelease);
    expect(diagnostic.mock.calls).toEqual([
      ["[Badehaus X] Could not check marketing suppression. Will retry."],
      ...(failsRelease ? [["[Badehaus X] Could not release an unsent marketing reservation. Will retry."]] : [])
    ]);
    stops.push(install()); // Both workers compete for the same due recipient on the next tick.
    await jest.advanceTimersByTimeAsync(90_000);
    expect(send.mock.calls.map(([message]) => message.subject)).toEqual(["Fixture", "Later"]);
    expect(await rows()).toMatchObject([
      { status: "completed", deliveries: { [member.value.id]: "failed" } },
      { status: "completed", deliveries: { [member.value.id]: "accepted" } }
    ]);
  } finally {
    stops.forEach(stop => stop());
    jest.useRealTimers();
    jest.restoreAllMocks();
    env.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index];
    });
    await rm(directory, { recursive: true, force: true });
  }
});

it("skips an unresolved claim so a later due campaign can still send", async () => {
  const directory = await mkdtemp(join(tmpdir(), "marketing-claim-"));
  const env = ["MARKETING_SEND_ENABLED", "MARKETING_FROM", "MARKETING_CONTACT_ADDRESS", "MARKETING_PUBLIC_API_URL"] as const;
  const previous = env.map(key => process.env[key]);
  Object.assign(process.env, { MARKETING_SEND_ENABLED: "true", MARKETING_FROM: "fixture@example.invalid",
    MARKETING_CONTACT_ADDRESS: "Fixture address", MARKETING_PUBLIC_API_URL: "https://example.invalid" });
  jest.useFakeTimers();
  const stop = [] as Array<() => void>;
  try {
    const repository = await createCommunityRepository(null, join(directory, "community.json"));
    const auth = createAuthService({ jwtSecret: "fixture", initialState: { users: [], sessions: [] } });
    const member = auth.adminCreateUser("claimed@example.invalid", "Fixture-pass123!", null, "registered", "free", "user");
    if (!member.ok) throw new Error("Expected a fixture account.");
    auth.updatePlus(member.value.id, { plusData: { marketing: { enabled: true, token: "b".repeat(64), history: [] } } });
    await repository.update(state => { state.settings.marketingCampaigns = [
      { id: "blocked", subject: "Blocked", body: "Fixture", segment: "all", status: "sending", atMs: 0, deliveries: { [member.value.id]: "claimed" } },
      { id: "later", subject: "Later", body: "Fixture", segment: "all", status: "scheduled", atMs: 0, deliveries: {} }
    ]; });
    const send = jest.fn().mockResolvedValue(undefined);
    stop.push(installGrowthRoutes(express(), {
      auth, repository, ledger: createReferralLedger(repository), persist: async () => {}, member: () => null,
      admin: () => null, displayName: async () => undefined, analytics: () => ({ enabled: false, daily: [] }),
      notify: () => {}, send
    }));
    await jest.advanceTimersByTimeAsync(15_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].subject).toBe("Later");
    const rows = await repository.readSetting<Array<{ id: string; status: string; deliveries: Record<string, string> }>>("marketingCampaigns");
    expect(rows).toMatchObject([
      { id: "blocked", status: "sending", deliveries: { [member.value.id]: "claimed" } },
      { id: "later", deliveries: { [member.value.id]: "accepted" } }
    ]);
  } finally {
    stop.forEach(fn => fn());
    jest.useRealTimers();
    env.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
    await rm(directory, { recursive: true, force: true });
  }
});
