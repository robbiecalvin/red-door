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
