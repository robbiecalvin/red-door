# Proposed release blockers

All entries require verification. Confirmed mandatory product security and privacy requirements must be satisfied before release. The owner may explicitly accept only discretionary residual risks. Review all security-classified findings, even outside Phase 01.

B006 and B039 block production release until verification establishes compliance with the prohibition on storing exact GPS coordinates. Approval to run a production migration authorizes execution only. Compliance requires separate verification of the resulting production data handling. Acceptance of discretionary residual risk cannot substitute for either step. Production cleanup requires explicit authorization.

- B002: Stop dropping unparsable rows on load. The next save deletes them permanently. (`backend/src/repositories/postgresAuthStateRepository.ts`)
- B006: Exact travel coordinates are written to `travel_mode_json` without coarsening or randomization. (`backend/src/repositories/postgresProfileRepository.ts`)
- B009: Recheck private-album access after reading the object. (`backend/src/server.ts`)
- B011: Apply new blocks before sending active presence. (`backend/src/server.ts`)
- B015: Reuse a Checkout session only for the same billing flow. (`backend/src/server.ts`)
- B019: Add `Cache-Control: private, no-store` to the `/chat/messages` success response. (`backend/src/server.ts`)
- B020: Admin account creation returns the stored user with password hash and salt fields. (`backend/src/server.ts`)
- B022: Check the password before returning the ban status. (`backend/src/services/authService.ts`)
- B027: Require HTTPS for every webhook hop that carries signup data. (`backend/src/services/earlyAccessWebhook.ts`)
- B028: Bound challenge nonces globally; the per-address limit does not cap total outstanding nonces. (`backend/src/services/googleSignIn.ts`)
- B029: Repeat early-access signups return the stored name, email and membership code. (`backend/src/services/earlyAccessService.ts`)
- B031: Admin accounts created through `/admin/users/create` skip the email ownership code. (`backend/src/services/authService.ts`)
- B039: Store imported scheduled-location coordinates only after server-side randomization. (`backend/src/routes/customerImportRoutes.ts`)
- B040: Adult library routes serve content without an explicit-content opt-in check. (`backend/src/routes/adultLibraryRoutes.ts`)
- B043: Expire discussion messages independently of the event. (`backend/src/services/publicPostingsService.ts`)
- B045: Do not persist actor-linked venue history. (`backend/src/services/cruisingSpotsService.ts`)
- B047: `POST /cruise-spots` creates public spots without an age check. (`backend/src/services/cruisingSpotsService.ts`)
- B049: Apply server-side location randomization before persistence. (`backend/src/services/mdBridge.ts`)
- B071: Re-read the recipient and sender after `readSetting` and before the reply is sent. (`backend/src/services/customerAutoReplies.ts`)
- B072: Spot history returns blocked authors' messages to the blocker over HTTP, while realtime delivery filters them. Apply the per-author block in the spot branch of `listMessages`. (`backend/src/services/chatService.ts`)
- B073: Guest session tokens reach other readers of spot chat history. (`backend/src/services/chatService.ts`)
- B075: Remove blocked viewers when the block takes effect. (`backend/src/routes/liveRoutes.ts`)
- B080: Retry persistence before confirming an opt-out. (`backend/src/routes/growthRoutes.ts`)
- F002: Exclude presence coordinates from durable demo state. (`frontend/src/app/api.ts`)
- F010: Ignore refresh results for sessions that are no longer active. (`frontend/src/app/App.tsx`)
- F015: Expire demo chat messages in storage and on read. (`frontend/src/app/api.ts`)
- F017: Keep device GPS out of persistent travel settings. (`frontend/src/app/App.tsx`)
- F019: Do not restore sessions from the `st` query parameter. (`frontend/src/app/App.tsx`)
- F030: Submit the ad report before confirming it to the user. (`frontend/src/app/Router.tsx`)
- F033: Keep known blocks when the block-list refresh fails. (`frontend/src/app/Router.tsx`)
- F035: Discard chat results for a posting that is no longer selected. (`frontend/src/app/Router.tsx`)
- F038: Prevent a pending snapshot from restoring removed presence. (`frontend/src/app/Router.tsx`)
- F039: Use the current travel center for each presence update. (`frontend/src/app/Router.tsx`)
- F044: Adult previews load on a URL flag, without a viewer opt-in. (`frontend/src/app/Router.tsx`)
- F048: Do not capture and send a camera frame without a preview. (`frontend/src/features/chat/ChatWindow.tsx`)
- F051: Discard the recording when the component unmounts. (`frontend/src/features/chat/ChatWindow.tsx`)
- F064: A failed server DELETE leaves the browser push subscription active after logout. (`frontend/src/app/pushNotifications.ts`)
- F069: Disclose the map provider’s access to browsing information. (`frontend/public/legal/privacy-2026-11-19.html`)
- F083: Clear the previous conversation before displaying the next one. (`frontend/src/app/MdPanel.tsx`)
- F084: Keep send completions in their originating conversation. (`frontend/src/app/MdPanel.tsx`)
- F086: Explicit adult video records are served without an opt-in check. (`frontend/src/app/AdultLibrary.tsx`)

For suspected historical exposure, assess incident scope separately using authorized, redacted evidence; do not infer exploitation from static review. Do not expose secrets or personal data in logs.

## Phase 06 verification

Phase 06 media and private-album findings are dispositioned in `FINDINGS_REGISTER.csv` and `PHASE_06_REVIEW_FINDINGS.csv`. Approved chat clips now follow the same owner, block, retention and signed-download controls as approved chat photos. The direct-upload finding was disproved because review media is intentionally normalized server-side before storage; the current route bounds input and persists only sanitized output.

This does not change the outstanding production conditions. Keep Live disabled until hosted LiveKit credential revocation is verified. Obtain approval and independent verification before handling legacy production coordinates, actor-linked venue history, browser state or backups. Mandatory privacy requirements remain release blockers.

## Phase 08 verification

Phase 08 payments, subscription and referral findings are dispositioned in `FINDINGS_REGISTER.csv` and `PHASE_08_REVIEW_FINDINGS.csv`. Deferred renewal setup processing now revalidates the canonical fixed monthly price and waits for durable auth state before acknowledging redeliveries. MD redemption, marketing campaign selection and the Growth dashboard retain their authoritative revocation, uncertain-send and payout invariants. Synthetic tests passed; no production billing or marketing operation was executed.

This does not change the outstanding production conditions. Keep Live disabled until the hosted provider rejects earlier LiveKit credentials after room closure. Obtain approval and independent verification before handling legacy production coordinates, actor-linked venue history, browser state or backups. Mandatory privacy requirements remain release blockers. B013 and B053 remain Phase 05 follow-up work.


## Phase 01 local verification

November 30, 2026. The items above retain the original review wording. The findings register records the current disposition and test evidence. All 35 primary findings were re-reviewed against current source. B049 is a false positive for exact MD coordinate storage, F083 and F084 belong to the dormant MD panel, and F044 and F086 consolidate under B040. B028, B031, B043, B047, B071 and F015 were verified in Phase 01 and annotated in their owning phase documents.

- B009 and B011 passed delayed-read API regressions. B075 passed the application closure retry and disposable LiveKit disconnection and reconnection checks. F030, F033, F035, F038 and F039 passed loopback Chromium regressions.
- B006, B039 and B045 passed approximate data and temporary check-in tests. Migration preparation passed with synthetic data. No production cleanup was authorized or executed.
- Release condition for LiveKit. Verify the eventual provider configuration rejects earlier credentials after room closure. The tested self-hosted profile disables automatic room creation. Keep Live disabled on any unverified provider configuration.
- Release condition for legacy data. Obtain approval for historical coordinates, actor-linked venue rows, browser state and backup handling. Rehearse and approve the final production runbook separately.
- B004 and B018 remain persistence work. The malformed-load fix in B002 does not establish safety for competing snapshots.

## Independent review corrections

The complete checkpoint review of `85a7898` contained 14 findings. Source inspection confirmed all 14. The separate `PHASE_01_REVIEW_FINDINGS.csv` links the original IDs and records evidence and tests. The original 179-finding register is unchanged. Consent durability and its error contract were addressed together, as were provider error handling and pending-stream coverage. The two LiveKit verification findings share the corrected admission and cleanup path.

The corrected disposable LiveKit check confirmed the protocol join response and provider-side admission, observed an open viewer immediately before room deletion, then verified disconnection and rejection of both earlier credentials. Hosted provider configuration remains a release condition. Location migration rehearsals remain synthetic. The consent journal keeps an accepted opt-out intent effective across restart while the account file is unavailable. If intent storage itself is unavailable, the request fails with HTTP 503 and must be retried.

## Final corrective pass

The second CodeRabbit review compared `88364c4` with `85a7898`. Source inspection confirmed all four findings, including the startup privacy finding. The correction register now has 18 entries and links the overlapping original findings. The original 179-entry register remains unchanged.

- **CR-P01-015.** With the startup migration authorized, the file-backed profile repository flushes a staged file and atomically replaces the legacy snapshot before serving reads. A failed required write aborts initialization. Clean stores are left alone, and guest profiles are excluded from rewritten snapshots. The server setting `AUTHORIZE_PROFILE_STARTUP_PRIVACY_CLEANUP=true` is opt-in and must remain unset in production until the legacy migration is approved.
- **CR-P01-016.** A pre-send suppression reservation is retryable. A failed suppression read prevents sending, and a failed release write emits a redacted diagnostic. On the next attempt, a worker can replace the stale reservation. Only the worker that still holds the reservation can record the durable send claim. Terminal outcomes and uncertain acceptance keep their existing handling.
- **CR-P01-017.** Reviewed S3 reads distinguish absence from provider failure. Album, group, and chat callers recheck access and report authorized storage failures as redacted HTTP 503 responses with `STORAGE_ERROR`. Missing or revoked media remains unavailable. Direct review routes retain their 503 response and include the stable code.
- **CR-P01-018.** Both deferred LiveKit signing promises are unconditionally released before settling pending requests and closing the test server. The concurrency and access assertions are intact.

Production release conditions remain unchanged. Verify the intended hosted LiveKit provider with the room-closure admission check before enabling Live. Separately approve the handling of legacy coordinates, actor-linked venue history, browser state and backups. All startup-write and migration rehearsals used synthetic stores.

## Phase 02 independent review correction

CR-P02-001 confirmed that a stale auth mutation could poison subsequent saves even though B004 and B018 already prevented overwrites. The correction separates queued operations and reconciles against a consistent PostgreSQL snapshot. Only independent operations with valid preconditions proceed. PostgreSQL 17 tests verified that a stale worker cannot recreate erased accounts or revoked sessions or overwrite updated credentials. This material persistence correction is at the independent review gate. Continuous cache coherence across workers remains outside this correction.

The two outstanding production conditions still apply. Keep Live disabled on unverified hosted LiveKit configurations until credential revocation is verified. Obtain explicit approval before handling production legacy coordinates, actor-linked venue history, browser state or backups. B013 and B053 remain Phase 05 chat acknowledgment and recovery work.

[Phase 02 review findings](PHASE_02_REVIEW_FINDINGS.csv)

## Second Phase 02 review

CR-P02-005 removes the duplicate verification-attempt cache and uses authoritative attempt state after reconciliation. CR-P02-006 keeps auth-backed requests gated until storage recovery completes. Local PostgreSQL HTTP tests verified these changes. The correction remains at the independent review gate.

CR-P02-007 confirms that B006 and B039 remain production release blockers. Synthetic coarsening and migration evidence verifies local behavior. Production compliance requires evidence from an authorized production process. The hosted LiveKit revocation condition also remains open.

## Phase 03 local implementation

B028 and B031 were reverified against their existing regression coverage. Phase 03 also covers expired sessions, Google failures, password-reset durability, revoked sockets and automated-reply erasure. The coordinator and deletion regressions passed against disposable PostgreSQL. The hosted LiveKit condition and the authorized and verified legacy privacy migration and backup condition remain open. Mandatory privacy requirements continue to gate production release.

[Phase 03 implementation report](../phase-03-hardening-report.md)

## Phase 09 local implementation

Phase 09 demo-mode consistency work is complete locally and remains at the independent review gate. Synthetic browser-storage regressions cover owner-scoped private uploads, persisted bans and session invalidation, rejected-content filtering, registration profile persistence, shared early-access validation, one local/remote client contract and stale-tab conflict recovery. No production data, live payments or marketing sends were used.

This phase does not change the outstanding release blockers. Keep Live disabled until hosted LiveKit credential revocation is verified. Obtain approval and independent verification before handling legacy production coordinates, actor-linked venue history, browser state or backups. Mandatory privacy requirements cannot be waived through owner risk acceptance. B013 and B053 remain Phase 05 follow-up work.

[Phase 09 implementation report](../phase-09-hardening-report.md)

## Phase 10 local implementation

Phase 10 performance and resource hardening is complete locally at the independent review gate. Repository reads, shutdown ingress draining, LiveKit cleanup, analytics buckets and attribution, active-tab live polling, PWA context stability and service-worker fallback were independently verified. The [Phase 10 implementation report](../phase-10-hardening-report.md) and [review register](PHASE_10_REVIEW_FINDINGS.csv) contain the evidence.

This phase does not resolve the outstanding production conditions. Keep Live disabled until hosted LiveKit credentials are independently shown to fail after room closure. Obtain explicit approval and independent verification before handling legacy production coordinates, actor-linked venue history, browser state or backups. Mandatory privacy requirements cannot be waived through owner risk acceptance. B013 and B053 remain Phase 05 follow-up work.
