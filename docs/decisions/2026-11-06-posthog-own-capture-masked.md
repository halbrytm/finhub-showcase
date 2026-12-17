# 2026-11-06 — PostHog's own capture on, masked; transaction context on single-row actions

**Supersedes in part:** [2026-10-15 — Usage events go to PostHog Cloud EU, named events only](2026-10-15-usage-events-go-to-posthog-eu.md).
Session replay and full autocapture stay off; the region, the person rule and the never-sent list are unchanged.

**Decision (owner, 2026-11-06, „z maskowaniem”, „dokładamy do posthog”).** PostHog's own `$pageview` / `$pageleave`
(URL reduced to the route template), web vitals (timings only), and rage clicks, dead clicks and heatmaps with every
element's text and attribute values masked, are switched on. Actions on one transaction carry coarse context: direction,
an amount bucket, foreign or not, the category's colour-group slug, source, pending, an age bucket, new-to-member. The
words are `.ai/design/usage-events.md` §0 and §2 „Transaction context”.

**Why.** The owner wants to learn PostHog on a real product, and the named events alone answer only the questions
asked in advance. The 2026-10-15 reasons for off — ids in URLs, element text — are now handled by the route-template
scrub and the masking, which /cto checks on one real payload of each kind before switching it on.

**Cost and reversal.** More event volume (still far under the free plan's 1 M) and a wider surface: a new PostHog
capture kind could carry text unless masked, so remote config and flags stay off (they would let project settings
switch captures on). Reversal is configuration in `src/lib/usage/client.ts`; data already sent stays at PostHog.
