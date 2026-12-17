/** #181 G2 verifier, pure: the suite in `digest-suite.ts` on the real functions. */
import { decideNewRowsDaily, previousEveningRunRange } from "../../supabase/functions/_shared/notify/decide.ts";
import { runScheduledChecks } from "../../supabase/functions/_shared/notify/checks.ts";
import { digestSuite } from "./digest-suite.ts";

digestSuite("real", { decideNewRowsDaily, previousEveningRunRange, runScheduledChecks });
