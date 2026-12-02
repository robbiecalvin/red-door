import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInMemoryProfileRepository } from "../backend/src/repositories/inMemoryProfileRepository";
import { createProfileService } from "../backend/src/services/profileService";
import { createChatService } from "../backend/src/services/chatService";
import { parseLocationMessage } from "../shared/locationPrivacy";

it("normalizes legacy file-backed travel settings and preserves privacy across edits and restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "profile-review-"));
  const storeFilePath = path.join(dir, "profiles.json");
  const profile = { userId: "member", displayName: "Fixture", age: 30, bio: "", stats: {}, galleryMediaIds: [], updatedAtMs: 1 };
  const exact = { enabled: true, lat: 49.282734, lng: -123.120735 };
  fs.writeFileSync(storeFilePath, JSON.stringify({ version: 1, profiles: [{ ...profile, travelMode: exact }] }));
  const repo = createInMemoryProfileRepository({ storeFilePath });
  const service = createProfileService({ repo });
  const session = { userType: "registered", userId: "member", ageVerified: true, tier: "premium" } as const;
  try {
    expect(await repo.getByUserId("member")).toMatchObject({ travelMode: { enabled: true, lat: 49.28, lng: -123.12 } });
    expect(await service.upsertMe(session, { ...profile, bio: "Edited" })).toMatchObject({ ok: true });
    expect(fs.readFileSync(storeFilePath, "utf8")).not.toContain("49.282734");
    expect(await createInMemoryProfileRepository({ storeFilePath }).getByUserId("member"))
      .toMatchObject({ bio: "Edited", travelMode: { enabled: true, lat: 49.28, lng: -123.12 } });
    expect(await service.upsertMe(session, { ...profile, travelMode: { ...exact, lat: 51.51673 } }))
      .toMatchObject({ ok: true, value: { travelMode: { enabled: true, lat: 51.52, lng: -123.12 } } });
    expect(await service.adminUpsertProfile("member", { ...profile, travelMode: { ...exact, enabled: false } }))
      .toMatchObject({ ok: true, value: { travelMode: { enabled: false } } });
    expect(JSON.parse(fs.readFileSync(storeFilePath, "utf8")).profiles[0].travelMode).toEqual({ enabled: false });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

it("rejects malformed structured locations and stores only canonical coordinates for valid pins", () => {
  const chat = createChatService();
  const session = { sessionToken: "fixture", userType: "registered", userId: "sender", mode: "cruise", ageVerified: true } as const;
  const send = (text: string) => chat.sendMessage(session, { chatKind: "cruise", toKey: "user:recipient", text });
  for (const text of ["LOCATION|1|2|extra", "LOCATION|1", "LOCATION||2", "LOCATION|north|2",
    "LOCATION|Infinity|2", "LOCATION|1|NaN", "LOCATION|91|2", "LOCATION|1|-181"]) {
    expect(parseLocationMessage(text)).toBeNull();
    expect(send(text)).toMatchObject({ ok: false, error: { message: "Invalid location message." } });
  }
  expect(send("LOCATION|49.282734|-123.120735")).toMatchObject({ ok: true, value: { text: "LOCATION|49.28|-123.12" } });
  expect(send("Meet at the station")).toMatchObject({ ok: true, value: { text: "Meet at the station" } });
});
