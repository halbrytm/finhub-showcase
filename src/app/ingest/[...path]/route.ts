import type { NextRequest } from "next/server";
import {
  FORWARDED_REQUEST_HEADERS,
  pickHeaders,
  relayTarget,
  RETURNED_RESPONSE_HEADERS,
} from "@shared/usage/relay.ts";

// `/ingest/*`: FinHub's own relay to PostHog EU (#120), where the usage events client sends
// (`api_host: "/ingest"`). Which host a path goes to and which headers cross are decided in
// `@shared/usage/relay.ts`; this handler only moves the bytes. Outside `src/proxy.ts`'s matcher,
// so an event never refreshes a session or redirects to `/login`, and it reads no session itself:
// it carries anonymous analytics, never household data.
//
// No upstream redirect is followed (`redirect: "manual"`, and `location` is not passed back), so the
// relay can only ever reach the two PostHog hosts.
const NO_STORE = "no-store";

function failed(status: number): Response {
  return new Response(null, { status, headers: { "Cache-Control": NO_STORE } });
}

async function relay(request: NextRequest): Promise<Response> {
  const target = relayTarget(request.url);
  if (target === null) return failed(404);

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers: pickHeaders(request.headers, FORWARDED_REQUEST_HEADERS),
      body: request.method === "POST" ? await request.arrayBuffer() : undefined,
      redirect: "manual",
      cache: "no-store",
    });
  } catch {
    return failed(502);
  }

  const headers = new Headers(pickHeaders(upstream.headers, RETURNED_RESPONSE_HEADERS));
  headers.set("Cache-Control", NO_STORE);
  return new Response(upstream.body, { status: upstream.status, headers });
}

export const GET = relay;
export const POST = relay;
