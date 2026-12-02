# CodeRabbit verification

After each coherent fix batch, run local tests first. From repository root, use `coderabbit usage` to check allowance, then `coderabbit review --deep --fresh --uncommitted --agent` for uncommitted changes, or `coderabbit review --deep --fresh --committed --base-commit <pre-fix-sha> --agent` for committed changes. Replace placeholder with actual SHA. Do not pass --use-credits. Additional context is limited to 16 KiB; omit broad folders. Save logs outside repository. Compare findings by behavior, not line number. A clean diff review is not proof of whole-repository safety. No old PRs need modification.

Final gate: all 179 IDs accounted for, confirmed blockers resolved, tests passed, product decisions documented, residual risk and uncovered files reported. No automatic deployment.

## Independent review corrections

The complete checkpoint review of `85a7898` contained 14 findings. Source inspection confirmed all 14. The separate `PHASE_01_REVIEW_FINDINGS.csv` links the original IDs and records evidence and tests. The original 179-finding register is unchanged. Consent durability and its error contract were addressed together, as were provider error handling and pending-stream coverage. The two LiveKit verification findings share the corrected admission and cleanup path.

The corrected disposable LiveKit check confirmed the protocol join response and provider-side admission, observed an open viewer immediately before room deletion, then verified disconnection and rejection of both earlier credentials. Hosted provider configuration remains a release condition. Location migration rehearsals remain synthetic. The consent journal keeps an accepted opt-out intent effective across restart while the account file is unavailable. If intent storage itself is unavailable, the request fails with HTTP 503 and must be retried.

Phase 04 implementation checkpoint `hardening/phase-04` verified F029, F036, F040 and F041. Map recovery now rebuilds failed styles, keeps the readiness watchdog active, and reapplies the latest camera center after initialization. Explicit persisted travel selections take precedence over device GPS. Targeted map recovery tests and typechecking passed; the branch stops at the independent review gate.

## Final corrective pass

The second CodeRabbit review compared `88364c4` with `85a7898`. Source inspection confirmed all four findings, including the startup privacy finding. The correction register now has 18 entries and links the overlapping original findings. The original 179-entry register remains unchanged.

- **CR-P01-015.** With the startup migration authorized, the file-backed profile repository flushes a staged file and atomically replaces the legacy snapshot before serving reads. A failed required write aborts initialization. Clean stores are left alone, and guest profiles are excluded from rewritten snapshots. The server setting `AUTHORIZE_PROFILE_STARTUP_PRIVACY_CLEANUP=true` is opt-in and must remain unset in production until the legacy migration is approved.
- **CR-P01-016.** A pre-send suppression reservation is retryable. A failed suppression read prevents sending, and a failed release write emits a redacted diagnostic. On the next attempt, a worker can replace the stale reservation. Only the worker that still holds the reservation can record the durable send claim. Terminal outcomes and uncertain acceptance keep their existing handling.
- **CR-P01-017.** Reviewed S3 reads distinguish absence from provider failure. Album, group, and chat callers recheck access and report authorized storage failures as redacted HTTP 503 responses with `STORAGE_ERROR`. Missing or revoked media remains unavailable. Direct review routes retain their 503 response and include the stable code.
- **CR-P01-018.** Both deferred LiveKit signing promises are unconditionally released before settling pending requests and closing the test server. The concurrency and access assertions are intact.

Production release conditions remain unchanged. Verify the intended hosted LiveKit provider with the room-closure admission check before enabling Live. Separately approve the handling of legacy coordinates, actor-linked venue history, browser state and backups. All startup-write and migration rehearsals used synthetic stores.

## Phase 02 independent review correction

The supplied Phase 02 review of the committed diff from `fce6bc3` covered 17 files and reported two minors, one unverified persistence concern, and zero confirmed major or critical findings. Independent local reproduction confirmed the persistence concern and both minors. The [Phase 02 review findings register](PHASE_02_REVIEW_FINDINGS.csv) records each disposition and links the original finding IDs.

Local verification includes two complete backend processes sharing disposable PostgreSQL 17, a held row lock to queue overlapping requests, and a backend restart. The test reproduces the original queue failure and checks the fix through production HTTP handlers. The [Phase 02 implementation report](../phase-02-hardening-report.md) records the test and build results. The material auth correction requires an independent review before Phase 02 can close. No additional source was sent for review.

## Second Phase 02 review

The supplied review of `cb0655c` covered 14 files and found four major issues, including one security-classified issue. It reported zero critical findings. Running the equal-value HTTP scenario on that checkpoint independently reproduced a 503 followed by a false 200. The [review register](PHASE_02_REVIEW_FINDINGS.csv) records the four dispositions. The [implementation report](../phase-02-hardening-report.md) records the coordinator invariants, local evidence and remaining gate. Additional external review is pending authorization. No source was transmitted during this correction.

## Third Phase 02 review

The supplied review of `5325582` covered 12 files and reported one major finding, zero critical findings and zero security-classified findings. The disposable PostgreSQL HTTP fixture reproduced CR-P02-008 at that checkpoint. PostgreSQL had removed the account, and the retry never recorded completion. The [review register](PHASE_02_REVIEW_FINDINGS.csv) and [implementation report](../phase-02-hardening-report.md) record the narrow correction and rechecked coordinator invariants. Phase 02 remains at the independent review gate. No source was transmitted during this correction.

## Fourth Phase 02 review and closure

The fourth review had one trivial test finding and no other findings. The CR-P02-009 test caught removal of the session predicate in a temporary checkout and passed with the predicate intact on disposable PostgreSQL. Phase 02 is closed after full local verification. The test-only addition did not require another independent review.

## Phase 03 implementation gate

The Phase 03 implementation branch starts at Phase 02 closure checkpoint `5c3653e`. The [Phase 03 report](../phase-03-hardening-report.md) records local evidence and finding dispositions. Independent review is pending. No source was transmitted for this phase.

## Phase 06 local implementation

Phase 06 was completed after independent source verification of all camera, media and private-album findings. Approved chat video and audio review submissions now use canonical review-chat references with owner-scoped preview, chat validation, signed downloads, retention references and reporting. Admin account creation now completes the selected profile video, media-review previews reject stale responses, and private-album mutations serialize against the latest authoritative Plus state. B033, B041 and F049 were disproved as false positives because the current server normalization, gallery validation and revision-safe capture paths already provide the required behavior.

The [Phase 06 review findings register](PHASE_06_REVIEW_FINDINGS.csv) and [Phase 06 implementation report](../phase-06-hardening-report.md) record the evidence. Targeted media, profile, chat and reporting tests, the Play media delivery smoke regression, typechecking and diff checks passed. No source was transmitted and no production data was changed.

The hosted LiveKit credential-revocation condition and the approved, independently verified legacy production privacy migration and backup handling remain open release blockers. Phase 07 subsequently started from checkpoint `693ea4a`.

## Phase 07 local implementation

Phase 07 was checked from the Phase 06 closure checkpoint `693ea4a`. B046 and B047 remain fixed. F023 was disproved against the current source: the backend cruising-spots loader and list service merge and protect the permanent seed set before every remote response, while the local client mirrors that authoritative policy. The [Phase 07 review findings register](PHASE_07_REVIEW_FINDINGS.csv) and [Phase 07 implementation report](../phase-07-hardening-report.md) record the evidence. No source changes were required and no production data was changed.

The hosted LiveKit credential-revocation condition and approved, independently verified legacy production privacy migration and backup handling remain open. Phase 08 subsequently started from checkpoint `830fddd` on `hardening/phase-08-final`.

## Phase 08 local implementation

Phase 08 was independently checked from the clean Phase 07 closure checkpoint `830fddd`. B048, B082, B083, B085, B087, B088, F088, F089 and F091 were confirmed and fixed. F062 and F075 were disproved as false positives; F071 and F077 remain fixed from earlier work. The [Phase 08 review findings register](PHASE_08_REVIEW_FINDINGS.csv) and [Phase 08 implementation report](../phase-08-hardening-report.md) record the source evidence and regression coverage.

The MD bridge now preserves provider revocations across delayed redemption responses, including the response-before-local-row race. Marketing workers skip only campaigns blocked solely by uncertain claims. Billing health and Checkout share strict public URL validation; metered prices are rejected; deferred renewal webhooks revalidate the canonical price and flush durable setup state before acknowledging replays. Growth dashboard payout and campaign state now reconcile against refreshed data and preserve in-flight edits.

Full local validation passed: 52 suites and 437 tests with 92.61% statements, 86.44% branches, 90.95% functions and 96.60% lines; typechecking; both edition builds; offline dependency audit with zero vulnerabilities; and `git diff --check`. Phase 08 stops at the independent review gate. No source was transmitted and no production data was changed.

The hosted LiveKit credential-revocation condition and approved, independently verified legacy production privacy migration and backup handling remain open. B013 and B053 remain recorded as Phase 05 follow-up work.

## Phase 09 local implementation

Phase 09 was implemented from the Phase 08 checkpoint `d906161` on `hardening/phase-09-final`. F003, F007, F011, F013, F014, F018 and F022 were confirmed and fixed; F012 and F015 were reverified as fixed. The [Phase 09 review findings register](PHASE_09_REVIEW_FINDINGS.csv) and [implementation report](../phase-09-hardening-report.md) record the source evidence and synthetic demo regressions.

The browser-local adapter now completes owner-scoped private uploads, persists and enforces bans, hides rejected public content, persists registration profiles, shares early-access validation and exposes one local/remote client contract. Revision-guarded durable state rejects stale tab writes without overwriting newer snapshots and allows a retry from the refreshed baseline.

Full local validation passed: 53 suites and 443 tests with 92.61% statements, 86.44% branches, 90.95% functions and 96.60% lines; typechecking; both edition builds; offline dependency audit with zero vulnerabilities; and `git diff --check`. Phase 09 stops at the independent review gate. No production data was modified and no source was transmitted externally.

The hosted LiveKit credential-revocation condition and approved, independently verified legacy production privacy migration and backup handling remain open. Mandatory privacy requirements remain non-waivable. B013 and B053 remain Phase 05 follow-up work.

## Phase 10 local implementation

Phase 10 was implemented from the clean Phase 09 checkpoint `d4fa5dd` on `hardening/phase-10-final`. B003, B014, B076, B077, B078, B079, F060, F073 and F074 were confirmed and fixed; B023, B050, B054, B056 and F057 were reverified from their existing corrections; F072 was disproved as a false positive because one provider owns the shared install-prompt listener and context. The [Phase 10 review findings register](PHASE_10_REVIEW_FINDINGS.csv) and [implementation report](../phase-10-hardening-report.md) record the source evidence and deterministic regressions.

Shutdown now refuses new ingress, drains WebSocket and HTTP work and flushes persistence before PostgreSQL closes. Live cleanup treats only explicit provider not-found outcomes as idempotent, while sweep failures remain observable without sensitive data. Analytics consent and reply attribution are corrected, live polling is scoped to the active tab, PWA context identity is stable and service-worker offline fallback is limited to network/abort failures.

The hosted LiveKit credential-revocation condition and approved, independently verified legacy production privacy migration and backup handling remain open. Mandatory privacy requirements remain non-waivable. B013 and B053 remain Phase 05 follow-up work. No production data was changed and no source was transmitted externally.
