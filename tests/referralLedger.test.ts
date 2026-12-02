import { createCommunityRepository } from "../backend/src/repositories/communityRepository";
import { createReferralLedger, creditStatus, eligibleForPayout } from "../backend/src/services/referralLedger";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("referral chargeback payout boundaries", () => {
  it("blocks an unpaid credit after a lost dispute and keeps the dispute retry-safe", async () => {
    const dir = mkdtempSync(join(tmpdir(), "red-door-referral-ledger-"));
    try {
      const repository = await createCommunityRepository(null, join(dir, "community.json"));
      const ledger = createReferralLedger(repository);
      await expect(ledger.record({ ownerId: "owner", buyerId: "buyer", invoiceId: "invoice", grossCents: 500, live: true })).resolves.toBe(true);
      await expect(ledger.review("invoice", "admin", "approve")).resolves.toMatchObject({ invoiceId: "invoice" });
      await expect(ledger.resolveChargeback("invoice", "dp_lost", "lost", "admin")).resolves.toBeUndefined();
      const credit = (await ledger.list())[0];
      expect(creditStatus(credit)).toBe("reversed");
      expect(eligibleForPayout(credit, Date.now() + 1)).toBe(false);
      await expect(ledger.recordPayout("owner", ["invoice"], "admin", "transfer")).rejects.toMatchObject({ code: "INVALID_STATE" });
      await expect(ledger.resolveChargeback("invoice", "dp_lostagain", "lost", "admin")).rejects.toMatchObject({ code: "INVALID_STATE" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
