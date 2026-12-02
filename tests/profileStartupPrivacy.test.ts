import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInMemoryProfileRepository } from "../backend/src/repositories/inMemoryProfileRepository";

it("persists authorized startup normalization atomically and avoids subsequent writes", async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "profile-startup-"));
  const storeFilePath = path.join(directory, "profiles.json");
  const member = { userId: "member", displayName: "Fixture", age: 30, bio: "Keep me", updatedAtMs: 1, galleryMediaIds: [],
    travelMode: { enabled: true, lat: 49.282734, lng: -123.120735 }, extra: "preserved" };
  const raw = JSON.stringify({ version: 1, marker: "preserved", profiles: [member, { ...member, userId: "guest:fixture" }] });
  fs.writeFileSync(storeFilePath, raw);
  try {
    const options = { storeFilePath, authorizeStartupPrivacyCleanup: true };
    const readOnly = createInMemoryProfileRepository({ storeFilePath });
    expect(await readOnly.getByUserId("member")).toMatchObject({ travelMode: { enabled: true, lat: 49.28, lng: -123.12 } });
    expect(fs.readFileSync(storeFilePath, "utf8")).toBe(raw);

    const rename = jest.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("Fixture write failure"); });
    expect(() => createInMemoryProfileRepository(options)).toThrow("Fixture write failure");
    expect(fs.readFileSync(storeFilePath, "utf8")).toBe(raw);
    expect(fs.readdirSync(directory)).toEqual(["profiles.json"]);

    createInMemoryProfileRepository(options);
    expect(JSON.parse(fs.readFileSync(storeFilePath, "utf8"))).toEqual({ version: 1, marker: "preserved", profiles: [
      { ...member, travelMode: { enabled: true, lat: 49.28, lng: -123.12 } }
    ] });
    const calls = rename.mock.calls.length;
    const restarted = createInMemoryProfileRepository(options);
    expect(await restarted.getByUserId("guest:fixture")).toBeNull();
    expect(rename).toHaveBeenCalledTimes(calls);
  } finally {
    jest.restoreAllMocks();
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
