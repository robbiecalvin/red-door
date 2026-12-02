import fs from "node:fs";
import fsp from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createEarlyAccessService } from "../backend/src/services/earlyAccessService";
import { createCruisingSpotsService } from "../backend/src/services/cruisingSpotsService";
import { createPostgresPool } from "../backend/src/repositories/postgresCore";

it("preserves the previous signup store when replacing it fails", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "phase02-signups-"));
  const filePath = join(dir, "signups.json");
  try {
    let code = 0;
    const service = createEarlyAccessService({ filePath, membershipCodeGenerator: () => `FIXTURE-${++code}` });
    expect((await service.registerInterest("First Member", "first@example.invalid")).ok).toBe(true);
    const rename = jest.spyOn(fsp, "rename").mockRejectedValueOnce(new Error("interrupted rename"));
    await expect(service.registerInterest("Second Member", "second@example.invalid")).rejects.toThrow("interrupted rename");
    expect(rename).toHaveBeenCalledWith(expect.stringContaining(filePath + "."), filePath);
    expect(fs.readdirSync(dir)).toEqual(["signups.json"]);
    expect((await createEarlyAccessService({ filePath }).validateMembershipCode("FIXTURE-1")).ok).toBe(true);
    expect((await service.registerInterest("Second Member", "second@example.invalid")).ok).toBe(true);
  } finally {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("loads the previous venue state after an interrupted replacement", () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "phase02-spots-"));
  const persistenceFilePath = join(dir, "spots.json");
  try {
    let id = 0;
    const service = createCruisingSpotsService({ persistenceFilePath, idFactory: () => `fixture-${++id}` });
    const session = { userType: "registered", userId: "fixture", sessionToken: "fixture", ageVerified: true } as const;
    const spot = { name: "First venue", address: "Fixture address", lat: 1, lng: 2, description: "Fixture description" };
    expect(service.create(session, spot).ok).toBe(true);
    jest.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("interrupted rename"); });
    expect(() => service.create(session, { ...spot, name: "Second venue" })).toThrow("interrupted rename");
    expect(fs.readdirSync(dir)).toEqual(["spots.json"]);
    for (const current of [service, createCruisingSpotsService({ persistenceFilePath })]) {
      const restored = current.listAll();
      expect(restored.ok && restored.value.filter(venue => venue.name.endsWith(" venue")).map(venue => venue.name)).toEqual(["First venue"]);
    }
  } finally {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

it("handles idle PostgreSQL errors without logging error data", async () => {
  const pool = createPostgresPool({ connectionString: "postgres://fixture@localhost/fixture", sourceEnvKey: "DATABASE_URL" });
  const report = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(() => pool.emit("error", new Error("fixture connection settings"))).not.toThrow();
    expect(report.mock.calls).toEqual([["[Badehaus X] An idle PostgreSQL connection was lost."]]);
  } finally {
    report.mockRestore();
    await pool.end();
  }
});


it("reports failed signup staging cleanup and preserves the replacement error", async () => {
  const dir = fs.mkdtempSync(join(tmpdir(), "phase02-signup-cleanup-"));
  const filePath = join(dir, "signups.json");
  try {
    const replacementError = new Error("synthetic replacement failure");
    const service = createEarlyAccessService({ filePath, membershipCodeGenerator: () => "FIXTURE" });
    jest.spyOn(fsp, "rename").mockRejectedValueOnce(replacementError);
    jest.spyOn(fsp, "rm").mockRejectedValueOnce(new Error("private fixture path and email"));
    const report = jest.spyOn(console, "error").mockImplementation(() => {});
    await expect(service.registerInterest("Synthetic Member", "private@example.invalid")).rejects.toBe(replacementError);
    expect(report.mock.calls).toEqual([["[Badehaus X] Could not remove a staged signup file."]]);
    const files = fs.readdirSync(dir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^signups\.json\..*\.tmp$/);
    expect(fs.statSync(join(dir, files[0])).mode & 0o777).toBe(0o600);
  } finally {
    jest.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
