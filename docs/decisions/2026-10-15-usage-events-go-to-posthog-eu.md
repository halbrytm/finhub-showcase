# 2026-10-15 — Usage events go to PostHog Cloud EU, named events only

**Decision (owner, 2026-10-15).** FinHub records how it is used — which screens, drawers, filters and sorts are opened,
and where a path stalls — in PostHog Cloud EU (Frankfurt), free plan, through `posthog-js` (a new dependency, approved
by the owner). Only events FinHub names itself are sent: autocapture is off (it records the text of the clicked element,
which here is a merchant or an amount) and session replay is off (it records the screen). A person is identified as the
household member's profile name only, never an email. Events go through FinHub's own domain (a rewrite), as PostHog
advises, so blockers do not drop them. /pm-cpo decides which events; /cto builds the mechanism (package 1, last task).

**Why.** The owner wants, after some weeks, to see which paths nobody uses (less is more) and where use has friction.
`activity_log` records changes only, not what is viewed. PostHog's free plan (1 M events, 1-year retention, 1 project,
no card; pricing page 2026-10-15) covers two members by two orders of magnitude, and the owner wants to learn the tool.
A table of our own was the alternative: no third party, but funnels, paths and retention would have to be built.

**Cost and reversal.** Event names and timestamps leave for a third party in the same region as the database; no
amounts, descriptions or merchants. Removing it is deleting one client module and the dependency; the history stays at
PostHog until the project is deleted. Session replay, if ever wanted, is a separate decision with full masking.
