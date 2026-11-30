import { readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import type { Pool } from "pg";
import { ensurePostgresSchema } from "../../backend/src/repositories/postgresCore";
import { createPostgresProfileRepository } from "../../backend/src/repositories/postgresProfileRepository";
import { createPostgresAuthStateRepository } from "../../backend/src/repositories/postgresAuthStateRepository";
import { createPostgresChatStateRepository } from "../../backend/src/repositories/postgresChatStateRepository";
import { createAuthService } from "../../backend/src/services/authService";
// Actual PostgreSQL engine via WASM; this is not evidence of the hosted database or its disk.
async function run(){
  const db=new PGlite();
  let failNextCursor = false;
  const statements: string[] = [];
  const query = async (sql: string, values?: unknown[]) => {
    statements.push(sql);
    if (failNextCursor && sql.includes("INSERT INTO chat_read_cursors")) {
      failNextCursor = false;
      throw new Error("Fixture interrupted chat write.");
    }
    return db.query(sql, values);
  };
  const pool={query,connect:async()=>({query,release(){}})} as unknown as Pool;
  try{
    await ensurePostgresSchema(pool);await ensurePostgresSchema(pool);
    let now=1800000000000;
    const make=(initialState?:Parameters<typeof createAuthService>[0]['initialState'])=>createAuthService({jwtSecret:'postgres-fixture-only',emailOnlyVerification:true,initialState:initialState??{users:[],sessions:[]},nowMs:()=>now,verificationCodeGenerator:()=>"123456",onVerificationCodeIssued:()=>{}});
    const repo=createPostgresAuthStateRepository(pool);let auth=make();auth.register('postgres@example.com','Strong-Test123!','');
    for(let n=0;n<5;n++)auth.verifyEmail('postgres@example.com','000000');
    await repo.saveState(auth.snapshotState());auth=make(await repo.loadState());
    const blocked=auth.verifyEmail("postgres@example.com","123456");assert.equal(blocked.ok,false);if(!blocked.ok)assert.equal(blocked.error.code,"RATE_LIMITED");
    const resend=auth.resendVerificationCode("postgres@example.com");assert.equal(resend.ok,false);if(!resend.ok)assert.equal(resend.error.code,"RATE_LIMITED");
    now+=900001;auth.resendVerificationCode('postgres@example.com');assert.equal(auth.verifyEmail("postgres@example.com","123456").ok,true);
    await repo.saveState(auth.snapshotState());const restored=await repo.loadState();
    assert.equal(restored.users[0].emailOwnershipVerifiedAtMs,now);assert.equal(restored.users[0].verificationAttemptCount,0);assert.equal(restored.users[0].emailVerified,true);
    assert.equal(make(restored).login("postgres@example.com","Strong-Test123!").ok,true);await createPostgresProfileRepository(pool).upsert({
      userId: "new-travel", displayName: "Fixture", age: 25, bio: "", stats: {}, galleryMediaIds: [], updatedAtMs: 1,
      travelMode: { enabled: true, lat: 49.282734, lng: -123.120735 }
    });
    const savedPoint = await query("SELECT travel_mode_json FROM profiles WHERE user_id = 'new-travel'");
    assert.deepEqual(savedPoint.rows[0], { travel_mode_json: { enabled: true, lat: 49.28, lng: -123.12 } });
    await query(`INSERT INTO profiles (user_id, display_name, age, bio, travel_mode_json, updated_at_ms)
      VALUES ('fixture-profile', 'Fixture', 25, '', '{"enabled":true,"lat":49.282734,"lng":-123.120735}', 1)`);
    await query(`UPDATE auth_users SET plus_data = '{"unrelated":"preserve","customerImport":{"scheduledLocations":[{"area":"Fixture","lat":49.28772,"lng":-123.12772}]}}'`);
    const migration = readFileSync(path.resolve(__dirname, "../../tools/phase-01/location-privacy.sql"), "utf8");
    await db.exec(migration);
    await db.exec(migration);
    const point = await query("SELECT travel_mode_json FROM profiles WHERE user_id = 'fixture-profile'");
    assert.deepEqual(point.rows[0], { travel_mode_json: { enabled: true, lat: 49.28, lng: -123.12 } });
    const schedule = await query("SELECT plus_data FROM auth_users WHERE email = 'postgres@example.com'");
    assert.deepEqual(schedule.rows[0], { plus_data: { unrelated: "preserve",
      customerImport: { scheduledLocations: [{ area: "Fixture", lat: 49.29, lng: -123.13 }] } } });
    await query("UPDATE auth_users SET password_hash_b64 = '' WHERE email = $1", ["postgres@example.com"]);
    await assert.rejects(repo.loadState(), /Invalid stored authentication user/);
    const preserved = await query("SELECT email FROM auth_users WHERE email = $1", ["postgres@example.com"]);
    assert.equal(preserved.rows.length, 1);
    await query("UPDATE auth_users SET password_hash_b64 = $1", [restored.users[0].passwordHashB64]);
    await query(`UPDATE profiles SET stats_json = '{"race":"Fixture","lastStiCheck":123,"bodyType":"legacy option"}' WHERE user_id = 'fixture-profile'`);
    const profiles = createPostgresProfileRepository(pool);
    assert.equal((await profiles.listAll()).length, 2);
    const legacy = await profiles.getByUserId("fixture-profile");
    assert.equal(legacy?.stats.bodyType, "legacy option");
    assert.equal(legacy?.stats.lastStiCheck, undefined);
    assert.equal(legacy?.stats.race, "Fixture");

    const other = createPostgresAuthStateRepository(pool);
    const stale = await other.loadState();
    const current = await repo.loadState();
    const creating = make(current);
    assert.equal(creating.register("another@example.invalid", "Strong-Test123!", "").ok, true);
    statements.length = 0;
    await repo.saveState(creating.snapshotState());
    assert.equal(statements.filter(sql => sql.includes("INSERT INTO auth_users")).length, 1);
    assert.equal(statements.some(sql => sql.includes("DELETE")), false);
    const newUser = creating.snapshotState().users.find(user => user.email === "another@example.invalid")!;
    const changed = { ...current.users[0], bannedReason: "newer writer" };
    await repo.saveState({ ...current, users: [changed, newUser] });
    await other.saveState(stale);
    const independent = make(stale);
    assert.equal(independent.register("independent@example.invalid", "Strong-Test123!", "").ok, true);
    await other.saveState(independent.snapshotState());
    const independentUser = independent.snapshotState().users.find(user => user.email === "independent@example.invalid")!;
    await assert.rejects(other.saveState({ ...stale, users: [{ ...stale.users[0], bannedReason: "stale writer" }, independentUser] }), /changed in another writer/);
    await assert.rejects(other.saveState({ ...stale, users: [independentUser] }), /changed in another writer/);
    const latest = await repo.loadState();
    assert.equal(latest.users.length, 3);
    assert.equal(latest.users.find(user => user.id === changed.id)?.bannedReason, "newer writer");

    const chat = createPostgresChatStateRepository(pool);
    const otherChat = createPostgresChatStateRepository(pool);
    const message = { messageId: "media-only", chatId: "cruise::spot:venue", chatKind: "cruise" as const,
      fromKey: "user:fixture", toKey: "spot:venue", createdAtMs: now, text: "",
      media: { kind: "image" as const, objectKey: "fixture-object", mimeType: "image/png" } };
    const cursor = { threadUserKey: "cruise::spot:venue::user:fixture", readAtMs: now };
    await otherChat.saveChange({ messages: [{ ...message, messageId: "other" }] });
    failNextCursor = true;
    await assert.rejects(chat.saveChange({ messages: [message], cursor }), /interrupted chat write/);
    assert.deepEqual((await otherChat.loadState()).threads[0].messages.map(row => row.messageId), ["other"]);
    await chat.saveChange({});
    await otherChat.saveChange({ cursor: { ...cursor, readAtMs: now - 1 } });
    assert.deepEqual((await otherChat.loadState()).readCursors, [cursor]);
    const reloaded = (await otherChat.loadState()).threads[0].messages.find(row => row.messageId === "media-only");
    assert.equal(reloaded?.media?.objectKey, "fixture-object");
    statements.length = 0;
    await chat.saveChange({ deletedMessageIds: ["media-only"], deletedCursorKeys: [cursor.threadUserKey] });
    assert.equal(statements.filter(sql => sql.startsWith("DELETE") && sql.includes("WHERE")).length, 2);
    assert.deepEqual((await otherChat.loadState()).threads[0].messages.map(row => row.messageId), ["other"]);

    console.log("PASS: PostgreSQL migration repeatability, lockout persistence, ownership evidence, session reload");
  }finally{await db.close();}
}
void run().catch(e=>{console.error(e);process.exitCode=1;});
