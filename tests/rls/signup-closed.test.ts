/**
 * Step 1.1 — AC39, written from the criterion's own words.
 *
 *   AC39. The system shall reject self-service sign-up; the two household
 *         accounts are provisioned out of band.
 *
 * The test is behavioural: it asks the running Auth API, by every route it
 * offers, to create an account, and asserts no account appears. The criterion
 * names no setting and no key, so neither does the assertion — it asks the
 * API and looks in `auth.users`.
 *
 * Two secondary checks sit underneath. One reads the checked-in
 * configuration, because a file that is wrong while a long-running container
 * is right is a trap that behaviour alone cannot see (see `authConfigMismatch`
 * in support.ts). The other refuses to accept a rate-limited refusal as
 * evidence: a 429 refuses the request without saying anything about sign-up.
 *
 * The email addresses and the phone number are invented; addresses use the
 * reserved `.invalid` TLD and the number is in a range Poland does not
 * assign, so nothing can reach a real inbox or handset. The API key is read
 * from `supabase status` at run time and never written down or logged.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Sql } from "postgres";

import { API_URL, authConfigMismatch, connect, readAuthConfig } from "./support.ts";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

const STACK_IS_DOWN =
  "Cannot read the local Supabase stack's API key. Start the stack with " +
  "`npm run db:start` and run `npm test -- rls` again. This test refuses to skip.";

/** Invented, and in a range Poland does not assign to subscribers. */
const INVENTED_PHONE = "+48111222333";

/** Invented. Shaped like a bcrypt digest, matching nothing. */
const INVENTED_PASSWORD_HASH =
  "$2a$10$wymyslonyhashwymyslonyhashwymyslonyhashwymyslonyhashwymys";

let sql: Sql;
let apiKey: string;

/** Every address this test hands to the API, so afterAll can clean up. */
const probeEmails: string[] = [];

function inventedEmail(label: string): string {
  const email = `verifier.${label}.${crypto.randomUUID().slice(0, 8)}@example.invalid`;
  probeEmails.push(email);
  return email;
}

function readApiKey(): string {
  let output: string;
  try {
    output = execFileSync("npx", ["supabase", "status", "-o", "env"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    throw new Error(STACK_IS_DOWN);
  }
  for (const name of ["PUBLISHABLE_KEY", "ANON_KEY"]) {
    const match = new RegExp(`^${name}="?([^"\\n]+)"?$`, "m").exec(output);
    if (match?.[1]) return match[1];
  }
  throw new Error(STACK_IS_DOWN);
}

interface Response {
  status: number;
  body: string;
}

async function postToAuth(path: string, body: unknown, withKey = true): Promise<Response> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (withKey) headers["apikey"] = apiKey;
  const response = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  return { status: response.status, body: await response.text() };
}

async function getFromAuth(path: string): Promise<Response> {
  const response = await fetch(`${API_URL}${path}`, {
    headers: { apikey: apiKey },
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  return { status: response.status, body: await response.text() };
}

async function userExists(email: string): Promise<boolean> {
  const rows = await sql<{ n: number }[]>`
    select count(*)::int as n from auth.users where email = ${email}
  `;
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * A 429 refuses the request without proving a thing about sign-up. Left
 * unchecked, every refusal assertion below would pass on a rate limit alone,
 * which is a test that has stopped testing.
 */
function notRateLimited(response: Response): void {
  const limited = response.status === 429 || response.body.includes("over_request_rate_limit");
  expect(
    limited,
    "the Auth API rate-limited this request, so its refusal is no evidence for AC39. " +
      "[auth.rate_limit] sign_in_sign_ups allows 30 requests per 5 minutes per IP and this " +
      `suite spends several of them. Wait five minutes and run \`npm test -- rls\` again. ` +
      `The API answered ${response.status}: ${response.body.slice(0, 200)}`,
  ).toBe(false);
}

/** Asserts a route to a new account was closed, and says what to check if it was not. */
function wasRefused(response: Response, route: string): void {
  notRateLimited(response);
  expect(
    response.status,
    authConfigMismatch(
      `${route} must be refused; the Auth API answered ${response.status}: ${response.body.slice(0, 200)}`,
    ),
  ).toBeGreaterThanOrEqual(400);
}

beforeAll(async () => {
  sql = await connect();
  apiKey = readApiKey();
}, 60_000);

afterAll(async () => {
  if (sql) {
    // If sign-up was (wrongly) allowed, do not leave the account behind.
    for (const email of probeEmails) {
      await sql`delete from auth.users where email = ${email}`;
    }
    await sql`delete from auth.users where phone = ${INVENTED_PHONE}`;
    await sql.end({ timeout: 5 });
  }
});

describe("AC39 — self-service sign-up is rejected", () => {
  it("refuses to create an account from an email and a password, and creates none", async () => {
    const email = inventedEmail("signup");

    const response = await postToAuth("/auth/v1/signup", {
      email,
      password: "wymyslone-haslo-do-testu-9182",
    });

    expect(await userExists(email), `sign-up created an account for ${email}`).toBe(false);
    wasRefused(response, "an email and password sign-up");
  }, 30_000);

  it("refuses the same sign-up when the caller sends no API key at all", async () => {
    const email = inventedEmail("signup.nokey");

    const response = await postToAuth(
      "/auth/v1/signup",
      { email, password: "wymyslone-haslo-do-testu-9182" },
      false,
    );

    expect(await userExists(email), `sign-up created an account for ${email}`).toBe(false);
    expect(response.status).toBeGreaterThanOrEqual(400);
  }, 30_000);

  it("refuses an anonymous sign-in, which would also hand out an authenticated token", async () => {
    const response = await postToAuth("/auth/v1/signup", {});

    wasRefused(response, "an anonymous sign-in");
    expect(response.body).not.toContain("access_token");
  }, 30_000);

  it("refuses a magic-link sign-up, the other self-service path to an account", async () => {
    const email = inventedEmail("otp");

    const response = await postToAuth("/auth/v1/otp", { email, create_user: true });

    expect(await userExists(email), `a magic link created an account for ${email}`).toBe(false);
    wasRefused(response, "a magic-link sign-up");
  }, 30_000);

  it("refuses a sign-up by phone number, the route that carries no email at all", async () => {
    const response = await postToAuth("/auth/v1/signup", {
      phone: INVENTED_PHONE,
      password: "wymyslone-haslo-do-testu-9182",
    });

    const rows = await sql<{ n: number }[]>`
      select count(*)::int as n from auth.users where phone = ${INVENTED_PHONE}
    `;
    expect(rows[0]?.n ?? 0, "a phone sign-up created an account").toBe(0);
    wasRefused(response, "a sign-up by phone");
  }, 30_000);

  it("refuses account creation through the admin endpoint with a public key", async () => {
    const email = inventedEmail("admin");

    const response = await postToAuth("/auth/v1/admin/users", {
      email,
      password: "wymyslone-haslo-do-testu-9182",
      email_confirm: true,
    });

    expect(await userExists(email), `the admin endpoint created an account for ${email}`).toBe(false);
    wasRefused(response, "admin account creation with a public key");
  }, 30_000);

  it("refuses an invitation sent with a public key, which would create the account too", async () => {
    const email = inventedEmail("invite");

    const response = await postToAuth("/auth/v1/invite", { email });

    expect(await userExists(email), `an invitation created an account for ${email}`).toBe(false);
    wasRefused(response, "an invitation sent with a public key");
  }, 30_000);

  it("offers no external identity provider to sign up with", async () => {
    // An enabled OAuth provider is self-service sign-up wearing someone
    // else's badge: a stranger with a Google account would arrive already
    // authenticated. The criterion allows exactly two accounts, both created
    // out of band, so no provider may hand out a third.
    const response = await getFromAuth("/auth/v1/authorize?provider=google");

    notRateLimited(response);
    expect(
      response.status,
      authConfigMismatch(
        `an external provider answered ${response.status}: ${response.body.slice(0, 200)}. ` +
          "A redirect (3xx) here means the provider is enabled and will create accounts.",
      ),
    ).toBeGreaterThanOrEqual(400);
  }, 30_000);

  it("cannot overwrite, re-password or duplicate an account that already exists", async () => {
    // The nastier shape of the same attack: not "make me an account" but
    // "make me *their* account". A sign-up that silently updated the row, or
    // added a second row on the same address, would hand a stranger the
    // household's data without ever creating a visibly new account.
    const email = inventedEmail("existing");
    await sql`
      insert into auth.users
        (id, instance_id, aud, role, email, encrypted_password,
         created_at, updated_at, email_confirmed_at)
      values (
        gen_random_uuid(), '00000000-0000-0000-0000-000000000000', 'authenticated',
        'authenticated', ${email}, ${INVENTED_PASSWORD_HASH}, now(), now(), now()
      )
    `;
    const snapshot = async (): Promise<{ id: string; encrypted_password: string }[]> =>
      sql<{ id: string; encrypted_password: string }[]>`
        select id::text as id, encrypted_password from auth.users where email = ${email}
      `;
    const before = await snapshot();
    expect(before.length, "the fixture account must exist before the attempt").toBe(1);

    const response = await postToAuth("/auth/v1/signup", {
      email,
      password: "inne-wymyslone-haslo-4242",
    });

    const after = await snapshot();
    expect(after.length, "sign-up added a second account on an address already in use").toBe(1);
    expect(after, "sign-up changed the account that already existed").toEqual(before);
    wasRefused(response, "a sign-up on an address already in use");
  }, 30_000);
});

describe("AC39 and AC27 — what the checked-in configuration must say", () => {
  // Behaviour is the evidence above; this is the tripwire behaviour cannot be.
  // An auth setting only reaches GoTrue when the container is recreated, so a
  // config.toml that is wrong can sit green against a container that is right
  // — until the next `supabase start`, or the first deploy, makes the file
  // true. Both directions are asserted, because both directions have a cost.

  it("closes self-service sign-up and anonymous sign-in", () => {
    const config = readAuthConfig();

    expect(
      config.signup,
      authConfigMismatch(
        "[auth] enable_signup must be false: AC39 rejects self-service sign-up, and this " +
          "is the key that does it (GOTRUE_DISABLE_SIGNUP).",
      ),
    ).toBe("false");
    expect(
      config.anonymousSignIns,
      authConfigMismatch(
        "[auth] enable_anonymous_sign_ins must be false: an anonymous sign-in is an " +
          "authenticated session no one was provisioned for.",
      ),
    ).toBe("false");
  });

  it("leaves the email provider on, because the two provisioned accounts sign in through it", () => {
    // AC39 says "reject self-service sign-up". It names no key, and
    // `[auth.email] enable_signup` is not the key that does it: the CLI maps
    // it to GOTRUE_EXTERNAL_EMAIL_ENABLED, which switches off the entire
    // email provider, sign-IN included. Setting it false refuses both
    // household accounts a session — AC27 permits a provisioned user to read
    // and write every row, and a user who cannot obtain a token reads
    // nothing — while adding nothing to AC39, since [auth] enable_signup
    // already refuses the stranger. So the criterion-derived expectation is
    // that this provider stays on, and the test that asserted "false" here
    // was asserting a defect.
    const config = readAuthConfig();
    const effective = config.emailProvider ?? "true"; // absent = the CLI default, which is on

    expect(
      effective,
      authConfigMismatch(
        "[auth.email] enable_signup must not be false. It is not a sign-up flag: it is the " +
          "email provider as a whole, and false locks both household accounts out of the app " +
          "they are the only users of, breaking AC27. Sign-up is closed by [auth] enable_signup.",
      ),
    ).toBe("true");
  });
});
