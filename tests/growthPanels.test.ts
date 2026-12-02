import { growthTotalCents, samePayoutGroup } from "../frontend/src/app/GrowthPanels";

describe("growth dashboard payout safeguards", () => {
  it("subtracts an applied chargeback offset from the paid total", () => {
    const credits = [
      { live: true, invoiceId: "paid", status: "earned", grossCents: 1499, refundedCents: 0, payout: { reference: "one" } },
      { live: true, invoiceId: "offset", status: "earned", grossCents: 1499, refundedCents: 0, payout: { reference: "two" }, chargeback: { disputeId: "dp_one", outcome: "lost" as const, applied: { reference: "offset" } } },
      { live: false, invoiceId: "sandbox", status: "earned", grossCents: 1499, refundedCents: 0, payout: { reference: "three" } }
    ];
    expect(growthTotalCents(credits, "paid", 500)).toBe(500);
  });
  it("only keeps a payout selection when its authoritative invoice set and amount are unchanged", () => {
    const group = { id: "owner", name: "owner@example.com", invoiceIds: ["one", "two"], adjustmentCents: 500, netCents: 500 };
    expect(samePayoutGroup(group, { ...group })).toBe(true);
    expect(samePayoutGroup(group, { ...group, invoiceIds: ["one"], netCents: 0 })).toBe(false);
    expect(samePayoutGroup(group, { ...group, adjustmentCents: 0, netCents: 1000 })).toBe(false);
  });
});
