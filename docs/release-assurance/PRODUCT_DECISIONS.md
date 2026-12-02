# Release Assurance Product Decisions

No new product decisions were invented in this run. The following decisions remain explicitly unresolved from the master plan:

- Whether an account deletion request for a banned member with an active subscription should cancel/settle automatically or be rejected before the ban while preserving cancellation access.
- Whether deferred paid enrollment and referral copy should remain paused until Checkout is enabled.
- Any production migration or retention treatment for legacy exact coordinates, actor-linked venue history, browser state and backups.

Resolved implementation boundary: the launch offer ends at midnight January 1, 2027 in America/Vancouver (PST, `2027-01-01T08:00:00Z`), so all of December 31 is included.
