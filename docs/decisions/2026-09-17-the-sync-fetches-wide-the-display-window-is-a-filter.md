# 2026-09-17 — The sync fetches wide; the display window is a filter

**Decision.** The first sync requests the widest window Enable Banking will serve (`date_from` =
today − 730 days) and stores every page raw. The owner's 2026-01-01 boundary filters what is
normalised into the transaction table and shown in the app — it never limits what is fetched.

**Why.** Lazur serves a rolling twelve months. Applying the display cut to the fetch would let
September–December 2025 age out of the API permanently, which is exactly the loss the
retain-raw-forever rule exists to prevent. Fetching wide costs one parameter and keeps every later
decision about merchants, keys and windows reversible.

**Cost.** More rows stored than shown. Irrelevant.

→ ZASADA: filtr nakładaj tak późno, jak się da. To, czego nie pobrałeś, jest stracone; to, co
pobrałeś i ukryłeś, można odsłonić.
