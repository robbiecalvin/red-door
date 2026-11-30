# Badehaus X Phase 01 implementation and verification

November 30, 2026 · Critical security and privacy

The repository started clean on `main` at `28e0b55`, the reviewed HEAD in the handoff. The baseline `c7d7d25` is an ancestor and the configured origin is `robbiecalvin/red-door`. The source review covered all 35 Phase 01 findings, all six security release blockers assigned to other phases, and the overlapping auth snapshot concerns in B004 and B018.

The local review gate passed on `hardening/phase-01`. All 35 findings have recorded source dispositions. Thirty have fixes and targeted evidence, two are duplicates of B040, two are obsolete in the active edition, and B049 is a false positive for exact MD coordinate persistence. The six release blockers owned by later phases were verified here and linked from their phase documents. This report distinguishes local acceptance from production release requirements.

## Changes

| Area | Implementation |
| --- | --- |
| Accounts | Project administrator-created users to a field allowlist. Require proof of email ownership for accounts created through the admin HTTP route. Check the password before revealing ban status. Bound outstanding Google sign-in challenges and return a retryable HTTP 429 at capacity. |
| Auth persistence | Reject malformed PostgreSQL auth snapshots at startup with a redacted error. A corrupt row can stop startup pending repair. B004 and B018 still cover competing writers and full snapshots. |
| Private media and discovery | Recheck album authorization during and after awaited reads. S3 album bytes stay behind the application URL and are read with a size cap and a deadline. Refresh the viewer session and resolve active presence after profile storage completes. Preserve known browser blocks and reject older presence snapshots after a removal. |
| Chat and capture | Send private, non-cacheable chat history. Apply per-author blocks to spot history and use opaque guest identities. Keep posting chat history with its active posting and session. Preview camera photos before sending, discard recordings on conversation teardown, and release media tracks. |
| Billing, signup, and preferences | Match open Stripe Checkout sessions to their account and billing flow. Use an identical accepted response for all valid early-access signups and require HTTPS on webhook hops. Retry failed marketing opt-out persistence. Remove browser push subscriptions even when API cleanup fails. |
| Explicit content | Require authenticated, age-eligible explicit intent before serving catalog records, previews, and profile favorites. The signed-in directory, classified previews, profile favorites, and public-site catalog gallery require a user action before requesting those records. Consent is view-scoped and defaults off. The Play edition continues to exclude these features. |
| Location and retention | Keep automatic device GPS out of saved travel settings. Scope browser travel choices to the signed-in member and require explicit activation. Approximate travel points, scheduled locations and public presence on the server. Approximate structured GPS pins shared in chat before storage. Remove presence from durable demo state. Apply the documented 120-day rule to demo Cruise history and private group discussion, even when the group remains active. Describe OpenFreeMap tile requests in the privacy policy. |
| Moderation and reply delivery | Submit ad and listing reports via the existing safety endpoint with the content ID and report reason. Gate cruising spot creation by verified age. Re-read account settings after pending auto-reply I/O. Close a LiveKit room after blocking a viewer with a previously issued credential. Recheck pending admissions, retry closure after provider failure, and return an error if immediate closure cannot be confirmed. |

## Targeted evidence

| Finding | Verified scenario |
| --- | --- |
| B009 | Hold a Play album read after the provider returned bytes, revoke its share, release the read, then assert HTTP 404 with an empty body. The storage guard independently discards bytes on revocation and refuses oversized S3 responses. |
| B011 | Pause the loopback presence endpoint at its profile repository read, block the visible member, resume the same request and assert the member is absent. Realtime removal messages are addressed only to the affected pair. |
| B075 | Mock provider outage during room closure, deny watch authorization immediately and retry closure. The pinned loopback LiveKit v1.9.12 instance disconnected its attached viewer and rejected both used and unused credentials for the deleted room with automatic creation disabled. Affected hosts start a fresh broadcast with a new room ID. |
| F030 | A browser report carries the selected ad ID and reason. Confirmation waits for the server, a failed request shows its error, and a successful retry confirms receipt. |
| F033 | A browser block list returns a known block, then returns HTTP 503. The blocked profile stays hidden and a control profile remains visible. |
| F035 | Select ad B with ad A's history still pending. Release the earlier response after B loads and verify that B's chat stays isolated. |
| F038 | Remove presence while a snapshot is held, then release the older response. The member stays hidden until a fresh snapshot explicitly makes the member visible. |
| F039 | Hold the device GPS callback until a travel selection changes. Confirm the outgoing presence update uses the new travel point and never the delayed GPS or the old unscoped browser value. |
| B006, B039, B045 | PGlite checks newly persisted travel precision and the repeatable migration. A loopback CSV import stores approximate schedules without activating travel. Venue tests exercise TTL, restart, aggregate retention and offline export without visit identities. |

## Verification

| Command | Result |
| --- | --- |
| `npm run typecheck` | Passed TypeScript and fixture typechecking. |
| `npm run test:coverage` | Passed all 411 tests in 47 suites with local FFmpeg and FFprobe on PATH. Coverage reached 92.12% statements, 86.29% branches, 91.34% functions and 96.50% lines. |
| `CHROMIUM_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node scripts/check-phase01-browser.cjs` | Passed all five pending frontend regressions and the earlier Phase 01 browser checks. |
| `node scripts/check-livekit-room-close.cjs` | Passed against a disposable container with synthetic credentials and loopback-only binding. Verified active disconnection and both reconnection checks. |
| `npm run build` | Standalone build passed. |
| `DUALMODE_EDITION=google-play DUALMODE_API_BASE_PATH=https://api.example.invalid DUALMODE_WS_URL=wss://api.example.invalid/ws npm run build` | Play build passed with inert endpoints. |
| `npm audit --audit-level=low` | Found zero vulnerabilities. |
| `git diff --check` | Passed. No project lint script is configured. |

Vite retains its existing large-bundle warning. Tests used loopback Stripe and SMTP fixtures, synthetic accounts and PGlite. No production provider was exercised.

## Privacy and rollout

- Public presence, selected travel locations and scheduled member locations use a stable two-decimal coordinate grid. Existing presence jitter applies to the coarse point. Automatic GPS never activates travel, and the browser no longer trusts the old unscoped travel key. Imports can still publish approximate schedules when the existing location-consent requirements are met.
- Venue check-ins expire after 60 minutes and are held in memory. Restart drops active check-ins. The service keeps a non-identifying action total and no durable visitor list. The total counts actions instead of tracking unique visitors over time. Publishing a venue still records its creator for moderation ownership.
- The copy-only venue export and database rehearsal SQL are under `tools/phase-01`. The SQL was applied twice to synthetic fixtures and the venue export was checked for preserving the source and refusing overwrite. No production cleanup was run.
- Before rollout, approve how to handle old application/browser data, backups and exports, including older precise structured GPS messages. Current code prevents new precise structured pins. Historical user-authored text and historical backups were outside the local migration rehearsal. Decide whether raw legacy records warrant a separate incident review using authorized, redacted evidence.
- Streaming can be enabled only with provider admission that rejects used and unused credentials after room deletion. The checked-in self-hosted configuration sets `room.auto_create: false`; hosted settings still need confirmation against this behavior. When the provider is unavailable, the app denies new authorization and reports closure as unconfirmed while retrying.
- B004 and B018 still cover competing auth writers and snapshot redesign. F083 and F084 require reconsideration only if MD returns. No Phase 02 work was performed.

No push, merge, deployment, production data change, live payment transaction or destructive production migration was performed.

## Independent review corrections

The complete checkpoint review of `85a7898` contained 14 findings. Source inspection confirmed all 14. The separate `PHASE_01_REVIEW_FINDINGS.csv` links the original IDs and records evidence and tests. The original 179-finding register is unchanged. Consent durability and its error contract were addressed together, as were provider error handling and pending-stream coverage. The two LiveKit verification findings share the corrected admission and cleanup path.

The corrected disposable LiveKit check confirmed the protocol join response and provider-side admission, observed an open viewer immediately before room deletion, then verified disconnection and rejection of both earlier credentials. Hosted provider configuration remains a release condition. Location migration rehearsals remain synthetic. The consent journal keeps an accepted opt-out intent effective across restart while the account file is unavailable. If intent storage itself is unavailable, the request fails with HTTP 503 and must be retried.

The corrections also normalize legacy file-backed travel state on load and write, use the same structured location parser in the backend and browser, persist expired group discussion cleanup at startup, and keep demo check-in counts current across venues. Fixture cases verify both adult-content consent mutation routes and use isolated import storage.

The correction run passed 419 tests in 49 suites with coverage thresholds met, typechecking, both edition builds, Chromium regressions, the disposable LiveKit v1.9.12 check, and Git whitespace inspection. The audit reported zero vulnerabilities. The PostgreSQL and venue migration rehearsals passed again in the complete suite. One earlier suite attempt hit a loopback port collision during smoke startup. The complete rerun passed without a test change for the collision.

## Final corrective pass

The second CodeRabbit review compared `88364c4` with `85a7898`. Source inspection confirmed all four findings, including the startup privacy finding. The correction register now has 18 entries and links the overlapping original findings. The original 179-entry register remains unchanged.

- **CR-P01-015.** With the startup migration authorized, the file-backed profile repository flushes a staged file and atomically replaces the legacy snapshot before serving reads. A failed required write aborts initialization. Clean stores are left alone, and guest profiles are excluded from rewritten snapshots. The server setting `AUTHORIZE_PROFILE_STARTUP_PRIVACY_CLEANUP=true` is opt-in and must remain unset in production until the legacy migration is approved.
- **CR-P01-016.** A pre-send suppression reservation is retryable. A failed suppression read prevents sending, and a failed release write emits a redacted diagnostic. On the next attempt, a worker can replace the stale reservation. Only the worker that still holds the reservation can record the durable send claim. Terminal outcomes and uncertain acceptance keep their existing handling.
- **CR-P01-017.** Reviewed S3 reads distinguish absence from provider failure. Album, group, and chat callers recheck access and report authorized storage failures as redacted HTTP 503 responses with `STORAGE_ERROR`. Missing or revoked media remains unavailable. Direct review routes retain their 503 response and include the stable code.
- **CR-P01-018.** Both deferred LiveKit signing promises are unconditionally released before settling pending requests and closing the test server. The concurrency and access assertions are intact.

Production release conditions remain unchanged. Verify the intended hosted LiveKit provider with the room-closure admission check before enabling Live. Separately approve the handling of legacy coordinates, actor-linked venue history, browser state and backups. All startup-write and migration rehearsals used synthetic stores.

The final corrective validation passed 422 tests across 50 suites with the coverage gates met. The focused regression and migration command passed 14 tests across six suites, and the API smoke suite exercised reviewed photo reads through the album, group and chat endpoints. Typechecking, both edition builds, the Chromium checks and Git whitespace checks passed. The dependency audit found zero vulnerabilities. A disposable LiveKit v1.9.12 instance disconnected its admitted viewer and rejected both used and unused credentials after closure.

## Closure

The third independent review reported one minor finding and zero major, critical or security findings. CR-P01-019 adds a fixed diagnostic for a failed suppression lookup. Both reservation cleanup paths log the lookup failure and preserve retry behavior without logging recipient or provider data. All three tests passed with `npm test -- --coverage=false tests/growthConsent.test.ts`. See the [closure register](hardening/PHASE_01_REVIEW_FINDINGS.csv).
