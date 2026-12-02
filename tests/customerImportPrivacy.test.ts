import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createInMemoryProfileRepository } from "../backend/src/repositories/inMemoryProfileRepository";
import { installCustomerImportRoutes } from "../backend/src/routes/customerImportRoutes";
import { createAuthService, type Session } from "../backend/src/services/authService";
import { createProfileService } from "../backend/src/services/profileService";

it("stores approximate imported schedules and does not activate member travel mode", async () => {
  const directory = await mkdtemp(join(tmpdir(), "customer-import-privacy-"));
  try {
    const auth = createAuthService({ jwtSecret: "import-fixture", initialState: { users: [], sessions: [] } });
    const repo = createInMemoryProfileRepository({ storeFilePath: join(directory, "profiles.json") });
    const app = express();
    app.use(express.json());
    installCustomerImportRoutes(app, { auth, profiles: createProfileService({ repo }),
      admin: () => ({ role: "admin" } as Session), persist: async () => {} });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const email = "phase01-import@example.com";
      const schedule = JSON.stringify([{ area: "Fixture", start: "08:00", end: "10:00",
        approx_latitude: 49.282734, approx_longitude: -123.120735 }]);
      const csv = [
        "source_customer_id,email,display_name,age,hide_location,location_consent_at,online_hours_per_day,scheduled_locations_json,approx_latitude,approx_longitude",
        `fixture-42,${email},Fixture import,27,false,2026-11-01T00:00:00Z,2,"${schedule.replace(/"/g, '""')}",49.234567,-123.234567`
      ].join("\n");
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/admin/customer-import/apply`, {
        method: "POST", headers: { "content-type": "application/json", connection: "close" }, body: JSON.stringify({ csv })
      });
      expect(await response.json()).toMatchObject({ results: [{ status: "imported" }] });
      const imported = auth.snapshotState().users.find(row => row.email === email);
      const importedPoint = imported?.plusData?.customerImport?.scheduledLocations?.[0];
      expect(importedPoint?.area).toBe("Fixture");
      expect(importedPoint?.lat).toBeGreaterThanOrEqual(49.27);
      expect(importedPoint?.lat).toBeLessThanOrEqual(49.29);
      expect(importedPoint?.lng).toBeGreaterThanOrEqual(-123.13);
      expect(importedPoint?.lng).toBeLessThanOrEqual(-123.11);
      expect(importedPoint?.lat).not.toBe(49.28);
      expect(importedPoint?.lng).not.toBe(-123.12);
      const profile = await repo.getByUserId(imported!.id);
      expect(profile).toMatchObject({ displayName: "Fixture import" });
      expect(profile?.travelMode).toBeUndefined();
      for (const action of ["preview", "apply"]) {
        const conflict = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/admin/customer-import/${action}`, {
          method: "POST", headers: { "content-type": "application/json", connection: "close" },
          body: JSON.stringify({ csv: csv.replace(email, "other@example.invalid") })
        });
        expect(await conflict.json()).toMatchObject({ results: [{ status: "error", message: expect.stringContaining("Source customer ID") }] });
      }
      expect(auth.snapshotState().users).toHaveLength(1);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
