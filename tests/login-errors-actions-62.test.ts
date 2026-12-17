/** #62 AC2: each auth server action renders the pure mapper's outcome. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { anonClient, connect, dropUsers, realUser, type RealUser } from "./support/real-household.ts";

const mock = vi.hoisted(() => ({
  /** When set, the actions get this real local-GoTrue client instead of the fake below (#102). */
  real: null as unknown,
  signInError: { status: 429, code: "over_request_rate_limit" } as { status?: number; code?: string },
  mfaError: { status: 429, code: "over_request_rate_limit" } as { status?: number; code?: string },
  signInWithPassword: vi.fn(),
  listFactors: vi.fn(),
  challengeAndVerify: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => mock.real ?? ({ auth: {
    signInWithPassword: mock.signInWithPassword,
    mfa: { listFactors: mock.listFactors, challengeAndVerify: mock.challengeAndVerify },
  } }),
}));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(`redirect:${path}`); } }));

import { signIn, verifyCode, verifyEnrolment } from "../src/app/(auth)/actions.ts";

const rate = "Zbyt wiele prób. Spróbuj ponownie za kilka minut.";
const outage = "Logowanie chwilowo nie działa. Spróbuj ponownie za chwilę.";

beforeEach(() => {
  vi.clearAllMocks();
  mock.signInWithPassword.mockImplementation(async () => ({ data: { user: null }, error: mock.signInError }));
  mock.listFactors.mockResolvedValue({ data: { totp: [{ id: "invented-factor" }], all: [] }, error: null });
  mock.challengeAndVerify.mockImplementation(async () => ({ error: mock.mfaError }));
});

function passwordForm() {
  const form = new FormData();
  form.set("email", "invented@example.invalid");
  form.set("password", "invented-secret");
  return form;
}
function codeForm(enrolment = false) {
  const form = new FormData();
  form.set("code", "123456");
  if (enrolment) form.set("factorId", "invented-factor");
  return form;
}

describe("#62 AC2 — all three auth actions use the mapping", () => {
  for (const [label, error, expected] of [
    ["rate limit", { status: 429, code: "over_request_rate_limit" }, rate],
    ["server failure", { status: 503 }, outage],
    ["network failure", { status: 0 }, outage],
  ] as const) {
    it(`signIn shows ${label} without changing the submitted e-mail`, async () => {
      mock.signInError = { ...error };
      expect(await signIn({}, passwordForm())).toEqual({ error: expected, email: "invented@example.invalid" });
      expect(mock.signInWithPassword).toHaveBeenCalledWith({ email: "invented@example.invalid", password: "invented-secret" });
    });
    it(`verifyCode shows ${label}`, async () => {
      mock.mfaError = { ...error };
      expect(await verifyCode({}, codeForm())).toEqual({ error: expected });
      expect(mock.challengeAndVerify).toHaveBeenCalledWith({ factorId: "invented-factor", code: "123456" });
    });
    it(`verifyEnrolment shows ${label}`, async () => {
      mock.mfaError = { ...error };
      expect(await verifyEnrolment({}, codeForm(true))).toEqual({ error: expected });
      expect(mock.challengeAndVerify).toHaveBeenCalledWith({ factorId: "invented-factor", code: "123456" });
    });
  }
});

// Job 1 AC2 against the real local GoTrue (#102: moved from tests/e2e/auth.spec.ts). A wrong password
// for a real account and any password for an e-mail no account has must come back as the same words,
// with the e-mail echoed and no redirect: nothing on the screen may tell the two apart.
describe("job 1 AC2 — wrong password and unknown e-mail read the same, through the real sign-in", () => {
  const sql = connect();
  let person: RealUser;
  beforeAll(async () => { person = await realUser(sql, { member: true, totp: true }); }, 30_000);
  afterAll(async () => {
    mock.real = null;
    if (person) await dropUsers(sql, [person.id]);
    await sql.end({ timeout: 5 });
  });

  it("returns the one wrong-credentials message for both, keeps each e-mail, and stays on the sign-in screen", async () => {
    const form = (email: string, password: string) => {
      const data = new FormData();
      data.set("email", email);
      data.set("password", password);
      return data;
    };
    const unknown = `unknown-${crypto.randomUUID().slice(0, 8)}@example.invalid`;
    mock.real = anonClient();
    const wrongPassword = await signIn({}, form(person.email, "incorrect invented password"));
    mock.real = anonClient();
    const unknownEmail = await signIn({}, form(unknown, person.password));
    expect(wrongPassword).toEqual({ error: "Nieprawidłowy e-mail lub hasło", email: person.email });
    expect(unknownEmail).toEqual({ error: "Nieprawidłowy e-mail lub hasło", email: unknown });
    // The right password does move on (a redirect to the code step), so the refusals above are real.
    mock.real = anonClient();
    await expect(signIn({}, form(person.email, person.password))).rejects.toThrow("redirect:/login/kod");
  });
});
