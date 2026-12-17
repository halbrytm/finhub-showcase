# 2026-09-17 — One-tap re-authorisation deferred out of the first slice

**Decision (the owner's, against a stated cost).** Renewing a bank consent stays a local script run
from a laptop. No redirect endpoint and no screen in the first slice. This supersedes the product
brief's Scope→Now and the consequence list in the pg_cron entry below, both of which put it in the
first spec.

**Cost, which he accepted having been shown it.** Consent lapses about three times a year — Orbita
every 90 days, Lazur every 180 — and each renewal needs the laptop. Enable Banking requires the
`redirect_url` to match a whitelisted value exactly, so adding the phone flow later means
re-registering a production URL with Enable Banking, not only building a screen.
