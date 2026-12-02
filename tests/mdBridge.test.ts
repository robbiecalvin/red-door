import express from "express";
import { once } from "node:events";
import { createHmac } from "node:crypto";
import http from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { createCommunityRepository } from "../backend/src/repositories/communityRepository";
import { createAuthService } from "../backend/src/services/authService";
import { mdSignature, validMdSignature, distanceKm, mdHash, preservesMdRevocation } from "../backend/src/services/mdBridge";
import { installMdBridge } from "../backend/src/services/mdBridge";
import { launchGrant, LAUNCH_END_MS, PROVIDER_LAUNCH_CODE, MEMBER_LAUNCH_CODE } from "../shared/plus";
import { scheduleParameters } from "../backend/src/services/renewalEnrollment";
describe("MD bridge authentication and launch billing",()=>{
  const secret="test-only-md-shared-secret-32-bytes-minimum",now=1700000000000,time=String(now/1000),nonce="test-nonce-that-is-unique",body='{"providerId":"one"}';
  it("authenticates the exact method, logical path, timestamp, nonce, and body",()=>{
    const signature=mdSignature(secret,time,nonce,"POST","/integrations/md/link",body);
    expect(validMdSignature(secret,time,nonce,"POST","/integrations/md/link",body,signature,now)).toBe(true);
    for(const [method,path,raw] of [["GET","/integrations/md/link",body],["POST","/integrations/md/live",body],["POST","/integrations/md/link",body+" "]])expect(validMdSignature(secret,time,nonce,method,path,raw,signature,now)).toBe(false);
    expect(validMdSignature(secret,time,nonce,"POST","/integrations/md/link",body,signature,now+301000)).toBe(false);
    expect(validMdSignature("short",time,nonce,"POST","/integrations/md/link",body,signature,now)).toBe(false);
  });
  it("calculates the 50 km discovery radius without exposing coordinates in a label",()=>{
    expect(distanceKm({lat:49.28,lng:-123.12},{lat:49.28,lng:-123.12})).toBe(0);
    expect(distanceKm({lat:49.28,lng:-123.12},{lat:50.28,lng:-123.12})).toBeGreaterThan(100);
    expect(mdHash("ticket")).not.toContain("ticket");
  });
  it("keeps a grant revoked when its redemption response began before revocation",()=>{
    const started=1700000000000;
    expect(preservesMdRevocation({id:"local",mdGrantId:"remote",mdProviderId:"provider",viewerId:"viewer",expiresAtMs:started+1000,revoked:true,revokedAtMs:started+1},started)).toBe(true);
    expect(preservesMdRevocation({id:"local",mdGrantId:"remote",mdProviderId:"provider",viewerId:"viewer",expiresAtMs:started+1000,revoked:true,revokedAtMs:started-1},started)).toBe(false);
    expect(preservesMdRevocation({id:"local",mdGrantId:"remote",mdProviderId:"provider",viewerId:"viewer",expiresAtMs:started+1000,revoked:true},started)).toBe(true);
    expect(preservesMdRevocation(undefined, started, started + 1)).toBe(true);
  });
  it("rejects a delayed redemption when the provider revokes before the local grant row exists", async () => {
    const directory = await mkdtemp(join(tmpdir(), "md-revocation-"));
    const secret = "fixture-md-shared-secret-that-is-at-least-32-bytes";
    const keySecret = "fixture-md-key-secret-that-is-at-least-32-bytes";
    const previous = { base: process.env.MD_API_BASE_URL, local: process.env.MD_ALLOW_LOCAL_TESTS, site: process.env.MD_SITE_URL };
    let release!: () => void;
    let remoteStarted!: () => void;
    let viewerId = "";
    const remoteReady = new Promise<void>(resolve => { remoteStarted = resolve; });
    const remoteRelease = new Promise<void>(resolve => { release = resolve; });
    const upstream = http.createServer(async (req, res) => {
      if (req.url !== "/integrations/red-door/chat/redeem") return res.writeHead(404).end();
      remoteStarted();
      await remoteRelease;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ paid: true, viewerId, providerId: "provider", grantId: "grant-new", expiresAtMs: Date.now() + 60 * 60 * 1000 }));
    });
    await new Promise<void>(resolve => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    Object.assign(process.env, { MD_API_BASE_URL: upstreamUrl, MD_ALLOW_LOCAL_TESTS: "true", MD_SITE_URL: "https://meetdiscreet.example" });
    const repository = await createCommunityRepository(null, join(directory, "community.json"));
    const auth = createAuthService({ jwtSecret: "fixture-md-jwt", initialState: { users: [], sessions: [] } });
    const provider = auth.adminCreateUser("provider@example.com", "Fixture-pass123!", null, "registered", "premium", "user");
    const viewer = auth.adminCreateUser("viewer@example.com", "Fixture-pass123!", null, "registered", "premium", "user");
    if (!provider.ok || !viewer.ok) throw new Error("Expected MD fixture accounts.");
    viewerId = viewer.value.id;
    const keyHash = createHmac("sha256", keySecret).update("fixture-key").digest("hex");
    auth.updatePlus(provider.value.id, { plusData: { ...provider.value.plusData, mdKeyHash: keyHash } });
    await repository.update(state => { state.settings.mdBridge = {
      links: [{ id: "link", rdUserId: provider.value.id, mdProviderId: "provider", keyHash, name: "Provider", photoUrl: "https://meetdiscreet.example/photo.jpg", profileUrl: "https://meetdiscreet.example/profile", lat: 49.28, lng: -123.12, mdPaidUntilMs: Date.now() + 86400000, liveUntilMs: 0, updatedAtMs: Date.now() }],
      grants: [], messages: [], tickets: [], nonces: {}, attempts: {}, revokedGrants: {}
    }; });
    const app = express();
    app.use(express.json());
    const session = { sessionToken: "fixture-session", userType: "registered" as const, tier: "premium" as const, plusExpiresAtMs: Date.now() + 86400000, mode: "cruise" as const, userId: viewer.value.id, ageVerified: true, hybridOptIn: false, expiresAtMs: Date.now() + 86400000 };
    installMdBridge(app, { auth, repository, member: () => ({ user: auth.getUser(viewer.value.id)!, session }), persist: async () => {}, blocked: () => false, secret, keySecret, appUrl: "https://badehaus.example", broadcast: () => {} });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const redemption = fetch(baseUrl + "/md/chat/redeem", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ providerId: "provider", code: "alpha-beta-gamma-delta" }) });
      await remoteReady;
      const revokeBody = JSON.stringify({ providerId: "provider", grantId: "grant-new" });
      const timestamp = String(Math.floor(Date.now() / 1000)), nonce = "fixture-revoke-nonce-1234";
      const revoke = await fetch(baseUrl + "/integrations/md/chat/revoke", { method: "POST", headers: { "content-type": "application/json", "x-md-timestamp": timestamp, "x-md-nonce": nonce, "x-md-signature": mdSignature(secret, timestamp, nonce, "POST", "/integrations/md/chat/revoke", revokeBody) }, body: revokeBody });
      expect(revoke.status).toBe(200);
      release();
      const result = await redemption;
      const payload = await result.json();
      expect({ status: result.status, payload }).toEqual({ status: 409, payload: expect.objectContaining({ code: "MD_GRANT_REVOKED" }) });
      const state = await repository.readSetting<{ grants: unknown[]; revokedGrants: Record<string, number> }>("mdBridge");
      expect(state?.grants).toEqual([]);
      expect(state?.revokedGrants["provider:grant-new"]).toEqual(expect.any(Number));
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await new Promise<void>(resolve => upstream.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
      if (previous.base === undefined) delete process.env.MD_API_BASE_URL; else process.env.MD_API_BASE_URL = previous.base;
      if (previous.local === undefined) delete process.env.MD_ALLOW_LOCAL_TESTS; else process.env.MD_ALLOW_LOCAL_TESTS = previous.local;
      if (previous.site === undefined) delete process.env.MD_SITE_URL; else process.env.MD_SITE_URL = previous.site;
    }
  });
  it.each([PROVIDER_LAUNCH_CODE,MEMBER_LAUNCH_CODE])("grants %s only until the fixed year-end deadline",code=>{
    expect(launchGrant(code.toLowerCase(),LAUNCH_END_MS-1)).toBe(LAUNCH_END_MS);
    expect(()=>launchGrant(code,LAUNCH_END_MS)).toThrow("expired");
  });
  it("schedules the first charge at January 1 and releases to ordinary monthly billing after one phase",()=>{
    const params=scheduleParameters("member","customer","payment-method","price-cad-799");
    expect(Number(params.get("start_date"))*1000).toBe(LAUNCH_END_MS);
    expect(params.get("phases[0][items][0][price]")).toBe("price-cad-799");
    expect(params.get("end_behavior")).toBe("release");
    expect(params.get("phases[0][iterations]")).toBe("1");
    expect(params.get("default_settings[collection_method]")).toBe("charge_automatically");
    expect(params.get("trial_end")).toBeNull();
  });
});
