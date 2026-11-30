import express from "express";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCommunityRepository } from "../backend/src/repositories/communityRepository";
import { installGrowthRoutes } from "../backend/src/routes/growthRoutes";
import { createAuthService } from "../backend/src/services/authService";
import { createReferralLedger } from "../backend/src/services/referralLedger";

it("retries the same unsubscribe after its first persistence failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "marketing-opt-out-"));
  const repository = await createCommunityRepository(null, join(directory, "community.json"));
  const auth = createAuthService({ jwtSecret: "consent-fixture", initialState: { users: [], sessions: [] } });
  const member = auth.adminCreateUser("consent@example.com", "Fixture-pass123!", null, "registered", "free", "user");
  if (!member.ok) throw new Error("Expected a fixture account.");
  const token = "a".repeat(64);
  auth.updatePlus(member.value.id, { plusData: { marketing: { enabled: true, token, history: [] } } });
  const persist = jest.fn().mockRejectedValueOnce(new Error("Fixture storage failure")).mockResolvedValue(undefined);
  const app = express();
  const stop = installGrowthRoutes(app, {
    auth, repository, ledger: createReferralLedger(repository), persist,
    member: () => null, admin: () => null, displayName: async () => undefined,
    analytics: () => ({ enabled: false, daily: [] }), notify: () => {}
  });
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/email/unsubscribe/${token}`;
    const request = () => fetch(url, { method: "POST", headers: { connection: "close" } });
    const failed = await request();
    expect(failed.status).toBe(503);
    await failed.json();
    const retried = await request();
    expect(retried.status).toBe(200);
    expect(await retried.text()).toContain("unsubscribed");
    expect(persist).toHaveBeenCalledTimes(2);
    expect(auth.getUser(member.value.id)?.plusData?.marketing).toMatchObject({ enabled: false, history: [{ enabled: false }] });
  } finally {
    stop();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});
