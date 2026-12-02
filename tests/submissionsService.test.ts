import { createSubmissionsService } from "../backend/src/services/submissionsService";

describe("submissionsService", () => {
  it("Given a submission When view is recorded Then view count increments", () => {
    const svc = createSubmissionsService({ nowMs: () => 100, idFactory: () => "s1" });
    const created = svc.create({ userType: "registered", userId: "u_1", ageVerified: true }, "Story", "Body");
    if (!created.ok) throw new Error("setup failed");
    svc.approve({ userType: "registered", userId: "admin_1", ageVerified: true, role: "admin" }, "s1");

    const viewed = svc.recordView("s1");
    expect(viewed.ok).toBe(true);
    if (!viewed.ok) throw new Error("unreachable");
    expect(viewed.value.viewCount).toBe(1);
  });

  it("Given a submission When valid rating is recorded Then aggregates update", () => {
    const svc = createSubmissionsService({ nowMs: () => 100, idFactory: () => "s1" });
    const created = svc.create({ userType: "registered", userId: "u_1", ageVerified: true }, "Story", "Body");
    if (!created.ok) throw new Error("setup failed");
    svc.approve({ userType: "registered", userId: "admin_1", ageVerified: true, role: "admin" }, "s1");

    const rated = svc.rate("s1", 4);
    expect(rated.ok).toBe(true);
    if (!rated.ok) throw new Error("unreachable");
    expect(rated.value.ratingCount).toBe(1);
    expect(rated.value.ratingSum).toBe(4);
  });

  it("Given invalid rating When rate is called Then RATING_OUT_OF_RANGE is returned", () => {
    const svc = createSubmissionsService({ nowMs: () => 100, idFactory: () => "s1" });
    const created = svc.create({ userType: "registered", userId: "u_1", ageVerified: true }, "Story", "Body");
    if (!created.ok) throw new Error("setup failed");
    svc.approve({ userType: "registered", userId: "admin_1", ageVerified: true, role: "admin" }, "s1");

    const rated = svc.rate("s1", 8);
    expect(rated.ok).toBe(false);
    if (rated.ok) throw new Error("unreachable");
    expect(rated.error.code).toBe("RATING_OUT_OF_RANGE");
  });

  it("rejects non-finite ratings and rejected submissions outside public reads", () => {
    const svc = createSubmissionsService({ nowMs: () => 100, idFactory: () => "s1" });
    const created = svc.create({ userType: "registered", userId: "u_1", ageVerified: true }, "Story", "Body");
    if (!created.ok) throw new Error("setup failed");
    expect(svc.recordView("s1")).toMatchObject({ ok: false, error: { code: "SUBMISSION_NOT_FOUND" } });
    svc.approve({ userType: "registered", userId: "admin_1", ageVerified: true, role: "admin" }, "s1");
    expect(svc.rate("s1", Number.NaN)).toMatchObject({ ok: false, error: { code: "RATING_OUT_OF_RANGE" } });
    svc.reject({ userType: "registered", userId: "admin_1", ageVerified: true, role: "admin" }, "s1");
    expect(svc.rate("s1", 3)).toMatchObject({ ok: false, error: { code: "SUBMISSION_NOT_FOUND" } });
  });

  it("Given disallowed kid-variation text in title/body When create is called Then INVALID_INPUT is returned", () => {
    const svc = createSubmissionsService({ nowMs: () => 100, idFactory: () => "s1" });
    const created = svc.create({ userType: "registered", userId: "u_1", ageVerified: true }, "K!D story", "Body");
    expect(created.ok).toBe(false);
    if (created.ok) throw new Error("unreachable");
    expect(created.error).toEqual({ code: "INVALID_INPUT", message: "Title contains disallowed language." });
  });

  it("Given a pending submission When listing publicly Then it is hidden until approved", () => {
    const svc = createSubmissionsService({ nowMs: () => 100, idFactory: () => "s1" });
    const created = svc.create({ userType: "registered", userId: "u_1", ageVerified: true }, "Story", "Body");
    expect(created.ok).toBe(true);

    const before = svc.list();
    expect(before.ok).toBe(true);
    if (!before.ok) throw new Error("unreachable");
    expect(before.value).toHaveLength(0);

    const approved = svc.approve({ userType: "registered", userId: "admin_1", ageVerified: true, role: "admin" }, "s1");
    expect(approved.ok).toBe(true);

    const after = svc.list();
    expect(after.ok).toBe(true);
    if (!after.ok) throw new Error("unreachable");
    expect(after.value).toHaveLength(1);
  });
});
