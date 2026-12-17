"use client";

import { countBucket, searchLengthBucket } from "@shared/usage/buckets.ts";
import { actionContext, trackAction } from "./actions";

// Kept only until this debounced request commits. The query is used for correlation locally;
// track receives only its length bucket and whether it starts with #.
let pending: { query: string; context: Record<string, unknown> } | null = null;
export function noteSearch(query: string): void {
  pending = query.trim() === "" ? null : { query, context: actionContext() };
}
export function settleSearch(query: string, results: number, filters: number): void {
  if (pending === null || pending.query !== query) return;
  const context = pending.context;
  pending = null;
  trackAction("search_settled", {
    length: searchLengthBucket(query.length), starts_with_hash: query.startsWith("#"),
    results: countBucket(results), filters_active: countBucket(filters),
  }, context);
}
