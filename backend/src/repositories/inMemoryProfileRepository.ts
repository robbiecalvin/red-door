import { normalizeTravelMode } from "../../../shared/locationPrivacy";
import fs from "node:fs";
import path from "node:path";

import type { Profile, ProfileRepository } from "../services/profileService";

type ProfileRepoOptions = Readonly<{
  storeFilePath?: string;
  authorizeStartupPrivacyCleanup?: boolean;
}>;

const DEFAULT_PROFILE_STORE_FILE_PATH = path.resolve(process.cwd(), "backend/.data/profiles.json");

function isProfileLike(value: unknown): value is Profile {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.userId === "string" &&
    typeof v.displayName === "string" &&
    typeof v.age === "number" &&
    typeof v.bio === "string" &&
    typeof v.updatedAtMs === "number" &&
    Array.isArray(v.galleryMediaIds)
  );
}

export function createInMemoryProfileRepository(options: ProfileRepoOptions = {}): ProfileRepository {
  const storeFilePath = options.storeFilePath ?? DEFAULT_PROFILE_STORE_FILE_PATH;
  const byUserId = new Map<string, Profile>();

  function load(): void {
    if (!fs.existsSync(storeFilePath)) return;
    const raw = fs.readFileSync(storeFilePath, "utf8");
    if (!raw.trim()) return;
    const parsed = JSON.parse(raw) as { version?: unknown; profiles?: unknown };
    if (parsed.version !== 1 || !Array.isArray(parsed.profiles)) {
      throw new Error("Invalid profile store format.");
    }
    let cleanupRequired = false;
    const profiles = [];
    for (const candidate of parsed.profiles) {
      if (!isProfileLike(candidate)) {
        profiles.push(candidate);
        continue;
      }
      const travelMode = normalizeTravelMode(candidate.travelMode);
      const profile = { ...candidate, travelMode };
      byUserId.set(profile.userId, profile);
      if (profile.userId.startsWith("guest:")) {
        cleanupRequired = true;
        continue;
      }
      if (candidate.travelMode && (!travelMode || candidate.travelMode.enabled !== travelMode.enabled ||
          candidate.travelMode.lat !== travelMode.lat || candidate.travelMode.lng !== travelMode.lng)) {
        cleanupRequired = true;
      }
      profiles.push(profile);
    }
    if (cleanupRequired && options.authorizeStartupPrivacyCleanup) writeAtomically({ ...parsed, profiles });
  }

  function writeAtomically(payload: unknown): void {
    const dir = path.dirname(storeFilePath);
    fs.mkdirSync(dir, { recursive: true });
    const staging = fs.mkdtempSync(path.join(dir, ".profile-write-"));
    try {
      const temporary = path.join(staging, "profiles.json");
      fs.writeFileSync(temporary, JSON.stringify(payload), { mode: 0o600, flush: true });
      fs.renameSync(temporary, storeFilePath);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }

  function persist(): void {
    const profiles = Array.from(byUserId.values()).filter(p => !p.userId.startsWith("guest:"));
    writeAtomically({ version: 1, profiles });
  }

  load();

  return {
    async erase(userId) {
      byUserId.delete(userId);
      persist();
    },
    async getByUserId(userId: string): Promise<Profile | null> {
      return byUserId.get(userId) ?? null;
    },
    async listAll(): Promise<ReadonlyArray<Profile>> {
      return Array.from(byUserId.values());
    },
    async upsert(profile: Profile): Promise<void> {
      byUserId.set(profile.userId, { ...profile, travelMode: normalizeTravelMode(profile.travelMode) });
      // Persist only registered/subscriber profiles; guest profiles remain session-ephemeral.
      if (!profile.userId.startsWith("guest:")) {
        persist();
      }
    }
  };
}
