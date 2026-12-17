import { refresh, revalidatePath } from "next/cache";

/**
 * The one call a Server Action that writes makes (#116). With `staleTimes.dynamic` above 0 the router keeps
 * the screens a member has seen, and Next's docs (`functions/refresh.md`, § Client cache behavior) say that
 * `refresh()` redraws only the calling route and leaves every other cached route as it was, while
 * `revalidatePath("/", "layout")` purges the whole client cache. So both: the purge drops every other
 * screen's cached copy, and `refresh()` draws the route that sent the write again.
 */
export function purgeClientCache(): void {
  revalidatePath("/", "layout");
  refresh();
}
