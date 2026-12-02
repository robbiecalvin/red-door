# Release Assurance Blockers

These conditions remain open until independently verified; local synthetic tests cannot close them:

1. Hosted LiveKit configurations must pass credential revocation verification. Keep Live disabled on unverified configurations.
2. Production handling of legacy exact coordinates, actor-linked venue history, browser state and backups requires explicit approval and verified migration/retention evidence. Exact personal GPS cannot be waived by risk acceptance.
3. Hosted transactional/recovery email delivery requires evidence in a controlled external inbox.
4. No production data, live payment transaction, deployment, merge or push is authorized in this run.

Product decisions are still required where the master plan identifies commercial behavior choices, including deletion of banned members with active subscriptions and whether to enable paid enrollment/referral copy after `FREE_PLUS_ENABLED=false`. The launch deadline is now fixed to midnight January 1, 2027 America/Vancouver (PST, 08:00Z).

Architecture follow-ups are intentionally not hidden: B013 and B053 remain Phase 05 follow-ups, and the inbox-table redesign represented by RA-B033 is outside this local release pass.
