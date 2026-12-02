import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import { installLiveRoutes } from "../backend/src/routes/liveRoutes";
import type { Session } from "../backend/src/services/authService";

it("closes the provider room on block, refuses further watch access and retries a failed closure", async () => {
  const keys = ["LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET", "LIVE_BETA_ENABLED"] as const;
  const previous = keys.map(key => process.env[key]);
  Object.assign(process.env, { LIVEKIT_URL: "wss://fixture.invalid", LIVEKIT_API_KEY: "fixture",
    LIVEKIT_API_SECRET: "fixture-key", LIVE_BETA_ENABLED: "true" });
  const rooms = new Set<string>();
  const listRooms = jest.spyOn(RoomServiceClient.prototype, "listRooms").mockImplementation(async () => [...rooms].map(name => ({ name })) as never);
  jest.spyOn(RoomServiceClient.prototype, "createRoom").mockImplementation(async args => {
    rooms.add(args.name);
    return { name: args.name } as never;
  });
  jest.spyOn(RoomServiceClient.prototype, "listParticipants").mockResolvedValue([
    { identity: "host", tracks: [{ source: TrackSource.CAMERA, muted: false }] }
  ] as never);
  const close = jest.spyOn(RoomServiceClient.prototype, "deleteRoom").mockImplementation(async name => { rooms.delete(name); });
  const sign = jest.spyOn(AccessToken.prototype, "toJwt").mockResolvedValue("synthetic-credential");
  const callbacks: Array<() => void> = [];
  const interval = jest.spyOn(global, "setInterval").mockImplementation((handler: () => void) => {
    callbacks.push(handler);
    return { unref() { return this; } } as NodeJS.Timeout;
  });
  let blocked = false;
  const app = express();
  const live = installLiveRoutes(app, {
    session: req => ({ userId: req.get("fixture-user"), sessionToken: req.get("fixture-user") } as Session),
    admin: () => null, eligible: () => true, discoverable: () => true,
    blocked: () => blocked, name: async () => "Fixture host", report: async () => "fixture-report"
  });
  interval.mockRestore();
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const request = (route: string, user: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${route}`, {
    method: "POST", signal: AbortSignal.timeout(3000), headers: { "fixture-user": user, connection: "close" }
  });
  let testFailed = false;
  try {
    const started = await request("/live", "host");
    expect(started.status).toBe(201);
    const { id } = await started.json();
    callbacks[0]();
    await new Promise<void>(resolve => setImmediate(resolve));
    const diagnostic = jest.spyOn(console, "error").mockImplementation(() => {});
    listRooms.mockRejectedValueOnce(new Error("fixture provider outage"));
    callbacks[0]();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(diagnostic).toHaveBeenCalledWith("[Badehaus X] Live sweep failed; retrying.");
    let release!: (token: string) => void;
    const olderToken = new Promise<string>(resolve => { release = resolve; });
    let releaseNew!: (token: string) => void;
    const newerToken = new Promise<string>(resolve => { releaseNew = resolve; });
    let entered!: () => void;
    const signing = new Promise<void>(resolve => { entered = resolve; });
    let enteredNew!: () => void;
    const signingNew = new Promise<void>(resolve => { enteredNew = resolve; });
    const pending: Promise<Response>[] = [];
    try {
      sign.mockImplementationOnce(() => { entered(); return olderToken; });
      const stale = request(`/live/${id}/watch`, "viewer");
      pending.push(stale);
      await Promise.race([signing, stale.then(() => { throw new Error("Older request finished before signing."); })]);
      sign.mockImplementationOnce(() => { enteredNew(); return newerToken; });
      const newer = request(`/live/${id}/watch`, "viewer");
      pending.push(newer);
      await Promise.race([signingNew, newer.then(() => { throw new Error("Newer request finished before signing."); })]);
      release("fixture-stale");
      expect((await stale).status).toBe(404);
      releaseNew("fixture-newer");
      expect(await (await newer).json()).toMatchObject({ token: "fixture-newer" });
    } finally {
      release("fixture-stale");
      releaseNew("fixture-newer");
      await Promise.allSettled(pending);
    }
    const watch = await request(`/live/${id}/watch`, "viewer");
    expect(watch.status).toBe(200);
    await watch.json();
    blocked = true;
    close.mockRejectedValueOnce(new Error("fixture provider outage"));
    await expect(live.revokeBlockedViewers("host", "viewer")).rejects.toThrow("fixture provider outage");
    expect((await request(`/live/${id}/watch`, "viewer")).status).toBe(404);
    await live.revokeBlockedViewers("host", "viewer");
    expect(rooms.has(id)).toBe(false);
    expect(close.mock.calls).toEqual([[id], [id]]);
    expect((await request(`/live/${id}/watch`, "viewer")).status).toBe(404);

    const alreadyGone = await request("/live", "host");
    expect(alreadyGone.status).toBe(201);
    const { id: alreadyGoneId } = await alreadyGone.json();
    rooms.delete(alreadyGoneId);
    close.mockRejectedValueOnce(Object.assign(new Error("room already removed"), { status: 404 }));
    const idempotent = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/live/${alreadyGoneId}`, {
      method: "DELETE", signal: AbortSignal.timeout(3000), headers: { "fixture-user": "host", connection: "close" }
    });
    expect(idempotent.status).toBe(200);
    expect((await idempotent.json()).ok).toBe(true);
  } catch (error) {
    testFailed = true;
    throw error;
  } finally {
    try {
      await live.shutdown();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    } catch (error) {
      if (!testFailed) throw error;
    } finally {
      jest.restoreAllMocks();
      keys.forEach((key, index) => {
        if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index];
      });
    }
  }
});
