# 2026-09-16 — Advertised consent validity is not a promise

**Decision.** Consent length is requested per bank, and the spike default drops to 90 days.

**Why.** `GET /aspsps?country=PL` reports `maximum_consent_validity` of 15552000 seconds
(180 days) for Lazur, Iskra, Orbita and PKO alike. Lazur granted 180 (`access.valid_until`
2027-03-15). Orbita failed the authorisation with `error=invalid_request` and succeeded on
an otherwise identical call at 90 days (`access.valid_until` 2026-12-15).

**Cost.** Orbita needs re-authorising four times a year, Lazur twice. The app has to track
the real expiry per connection and warn before it lapses — a silent expiry means data quietly
stops arriving, which is the failure mode the owner would notice last.

**Update 2026-12-04.** At the owner's request one trial at 150 days: Orbita granted it (`access.valid_until`
2027-05-03), so Orbita now requests 150 and renews about twice a year, like Lazur. 180 stays refused (2026-09-16).
