# Badehaus X Phase 08 implementation report

December 2, 2026 · Payments, subscriptions and referrals

Phase 08 was started from the clean Phase 07 closure checkpoint `830fddd` on `hardening/phase-08-final`. Every Phase 08 register row was independently checked against the current source. Six backend findings and five frontend findings were confirmed and fixed; F062 and F075 were disproved as false positives. No production data was accessed or changed and no source was transmitted externally.

## Finding dispositions

| Finding | Disposition | Evidence |
| --- | --- | --- |
| B048 | Fixed | Delayed MD redemptions cannot reactivate a grant revoked during verification. Provider revocation tombstones cover the response-before-local-row race. |
| B082 | Fixed | Campaign selection skips a due row whose only remaining work is an uncertain claimed delivery, without automatically retrying that delivery. |
| B083 | Fixed | Health diagnostics and Checkout share strict HTTPS public URL parsing. |
| B085 | Fixed | Fixed monthly Plus validation rejects metered recurring prices. |
| B087 | Fixed | Deferred renewal processing re-fetches and validates the canonical Plus price immediately before provider creation. |
| B088 | Fixed | Redelivered processed setup events flush auth persistence before acknowledgment; the first path waits for the same durable outcome. |
| F062 | False positive | Only a subscription created by the current enable attempt is unsubscribed after registration failure. |
| F071 | Fixed | Store comparison uses the documented CAD $7.99 monthly price. |
| F075 | False positive | Billing refresh errors are rendered in both billing branches. |
| F077 | Fixed | Membership and referral load errors use the shared visible error alert. |
| F088 | Fixed | Selected payouts are invalidated if refreshed invoice membership, adjustment or amount changes. |
| F089 | Fixed | Campaign form and draft responses use a revision guard to preserve edits made while requests are pending. |
| F091 | Fixed | Applied chargeback offsets are subtracted from the paid dashboard total. |

The complete correction register is [PHASE_08_REVIEW_FINDINGS.csv](hardening/PHASE_08_REVIEW_FINDINGS.csv); the master dispositions remain in [FINDINGS_REGISTER.csv](hardening/FINDINGS_REGISTER.csv).

## Implementation details

- `MdGrant` now records revocation time and `MdState` retains short-lived provider revocation tombstones. Redemption compares the request start against both sources before mutating the authoritative grant.
- Marketing delivery scans due campaigns and skips only rows blocked solely by an uncertain claim. It continues to preserve the no-automatic-retry rule for unknown provider outcomes.
- Stripe billing uses one public URL parser for readiness and hosted Checkout. Price assertions reject metered recurring prices, and the deferred renewal webhook performs a second canonical price fetch before schedule/subscription creation.
- Renewal setup redeliveries flush the auth persistence coordinator before returning success. The API smoke fixture restarts the backend, replays the setup event and confirms exactly one durable schedule.
- Growth dashboard state reconciliation compares authoritative payout identity and amounts. Campaign draft/submission actions track a revision counter, and paid totals exclude applied offsets.

## Regression evidence

- `tests/mdBridge.test.ts`: signature/radius coverage plus a two-listener delayed redemption/revocation integration using an isolated file repository and synthetic accounts. The response is rejected and no active grant row is created.
- `tests/growthConsent.test.ts`: an unresolved claimed delivery no longer blocks a later due campaign.
- `tests/subscriptionService.test.ts`: metered price rejection and strict URL validation.
- `tests/growthPanels.test.ts`: applied-offset totals and payout selection invalidation helpers.
- `tests/apiSmoke.test.ts`: deferred renewal price path and a backend restart before setup redelivery; one schedule remains durable and cancellation is preserved.

## Validation

- `npm run test:coverage` — passed: 52 suites, 437 tests; 92.61% statements, 86.44% branches, 90.95% functions and 96.60% lines.
- `npm run typecheck` — passed.
- `npm run build` — passed (standard edition).
- `DUALMODE_EDITION=google-play DUALMODE_API_BASE_PATH=https://api.example.invalid DUALMODE_WS_URL=wss://api.example.invalid/ws DUALMODE_PUBLIC_APP_URL=https://example.invalid/ npm run build` — passed (Google Play edition with synthetic HTTPS endpoints).
- `npm audit --audit-level=low --offline` — passed with zero vulnerabilities. The online advisory endpoint was unavailable in the sandbox (`ENOTFOUND registry.npmjs.org`); no dependency changes were made.
- `git diff --check` — passed.

## Gate assessment

Phase 08 implementation is complete locally and is stopped at the independent review gate. Phase 09 has not started. The hosted LiveKit credential-revocation verification and the approved, independently verified legacy production coordinate, actor-linked history, browser-state and backup handling remain release blockers. Mandatory privacy requirements remain non-waivable. B013 and B053 remain recorded as Phase 05 follow-up dispositions.
