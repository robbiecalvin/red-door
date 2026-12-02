import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createCruisingSpotsService } from "../backend/src/services/cruisingSpotsService";
import { ACTIVE_SPOT_CHECK_IN_MS, approximateLocationMessage } from "../shared/locationPrivacy";

it("expires actor-linked visits, persists only aggregates, and never restores live check-ins after restart", () => {
  let now = 1000;
  const changed = jest.fn();
  const service = createCruisingSpotsService({ idFactory: () => "fixture", nowMs: () => now, onStateChanged: changed });
  const creator = { userType: "registered", userId: "creator", ageVerified: true } as const;
  const visitor = { ...creator, userId: "fixture-visitor" };
  expect(service.create(creator, { name: "Fixture pier", description: "A public place", address: "Fixture address", lat: 49, lng: -123 }).ok).toBe(true);
  expect(service.checkIn(visitor, "fixture").ok).toBe(true);
  expect(service.recordAction(visitor, "fixture").ok).toBe(true);
  expect(service.listCheckIns("fixture")).toMatchObject({ ok: true, value: [{ actorKey: "user:fixture-visitor" }] });
  const snapshot = changed.mock.lastCall![0];
  expect(JSON.stringify(snapshot)).not.toContain("fixture-visitor");
  const restarted = createCruisingSpotsService({ initialState: snapshot });
  expect(restarted.listCheckIns("fixture")).toEqual({ ok: true, value: [] });
  expect(restarted.listAll()).toMatchObject({ ok: true, value: expect.arrayContaining([expect.objectContaining({ spotId: "fixture", actionCount: 1, checkInCount: 0 })]) });
  now += ACTIVE_SPOT_CHECK_IN_MS;
  expect(service.listCheckIns("fixture")).toEqual({ ok: true, value: [] });
});

it("writes a new offline venue export without changing the source or disclosing visit identities", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "badehaus-venue-migration-"));
  const source = path.join(dir, "source.json");
  const output = path.join(dir, "sanitized.json");
  const original = JSON.stringify({ version: 1, spots: [{ spotId: "fixture", actionCount: 3, checkInCount: 1 }],
    checkIns: [{ actorKey: "user:fixture-visitor" }], actions: [{ actorKey: "user:fixture-visitor" }] });
  fs.writeFileSync(source, original);
  const run = (dest: string) => spawnSync(process.execPath,
    [path.join(__dirname, "../tools/phase-01/export-venue-aggregates.cjs"), source, dest]);
  try {
    expect(run(output).status).toBe(0);
    expect(run(output).status).not.toBe(0);
    expect(run(source).status).not.toBe(0);
    expect(fs.readFileSync(source, "utf8")).toBe(original);
    expect(JSON.parse(fs.readFileSync(output, "utf8"))).toEqual({
      version: 1, spots: [{ spotId: "fixture", actionCount: 3, checkInCount: 0 }], checkIns: [], actions: []
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it("approximates location attachments while preserving ordinary conversation text", () => {
  expect(approximateLocationMessage("LOCATION|49.282734|-123.120735")).toBe("LOCATION|49.28|-123.12");
  expect(approximateLocationMessage("Meet at the station")).toBe("Meet at the station");
});
