/**
 * Maps the two Enable Banking responses the bootstrap needs (§7.0).
 *
 * The two responses carry different things and neither is sufficient alone
 * — verified against `spike/eb/raw/{lazur,orbita}/session*.json` by /cto:
 *
 *   | from                     | fields                                                          |
 *   |--------------------------|------------------------------------------------------------------|
 *   | `POST /sessions`         | `session_id`, `accounts[]` as full objects: `uid`, `name`,       |
 *   |                          | `product`, `currency` (plus fields this step does not use)       |
 *   | `GET /sessions/{id}`     | `status` (observed `AUTHORIZED`), `access.valid_until` — but     |
 *   |                          | `accounts[]` here is bare uid strings                            |
 *
 * So `eb_session_id` and every `accounts` row (AC32) come from the POST;
 * `consent_valid_until` and `status` (AC36) come from the GET. `AUTHORIZED`
 * maps to `active`; any other value maps to `rejected` (§7.0).
 *
 * Iskra spec AC3a: an account's own IBAN is read from `account_id.iban` (present
 * on Iskra's account — docs/bank-behaviour.md § Iskra Bank) so the bootstrap
 * can store it as `accounts.own_number`. The field is left out, not set to
 * null, when the bank sends none, so an account without one maps exactly as
 * before.
 */

export interface BootstrappedAccount {
  ebAccountUid: string;
  name: string;
  product: string | null;
  currency: string;
  /** EB's cross-session account matching key; `null` when the bank sent none. */
  identificationHash: string | null;
  /** `account_id.iban` as the bank sent it; absent when it sent none (AC3a). */
  iban?: string;
}

export interface SessionCreated {
  ebSessionId: string;
  accounts: BootstrappedAccount[];
}

function requireObject(value: unknown, context: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${context} is not a JSON object`);
  }
  return value as Record<string, unknown>;
}

function requireNonEmptyString(value: unknown, context: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${context} is missing or not a non-empty string`);
  }
  return value;
}

/** Maps a `POST /sessions` response body to the session id and its accounts (AC32). */
export function mapSessionCreateResponse(body: unknown): SessionCreated {
  const raw = requireObject(body, "POST /sessions response");
  const ebSessionId = requireNonEmptyString(raw["session_id"], "POST /sessions response 'session_id'");

  const rawAccounts = raw["accounts"];
  if (!Array.isArray(rawAccounts)) {
    throw new Error("POST /sessions response 'accounts' is missing or not an array");
  }

  const accounts = rawAccounts.map((entry, index) => {
    const acc = requireObject(entry, `POST /sessions response 'accounts[${index}]'`);
    const ebAccountUid = requireNonEmptyString(acc["uid"], `POST /sessions response 'accounts[${index}].uid'`);
    const name = requireNonEmptyString(acc["name"], `POST /sessions response 'accounts[${index}].name'`);
    const currency = requireNonEmptyString(
      acc["currency"],
      `POST /sessions response 'accounts[${index}].currency'`,
    );
    const rawProduct = acc["product"];
    const product = typeof rawProduct === "string" && rawProduct.length > 0 ? rawProduct : null;
    const rawHash = acc["identification_hash"];
    const identificationHash = typeof rawHash === "string" && rawHash.length > 0 ? rawHash : null;
    const rawAccountId = acc["account_id"];
    const rawIban =
      typeof rawAccountId === "object" && rawAccountId !== null && !Array.isArray(rawAccountId)
        ? (rawAccountId as Record<string, unknown>)["iban"]
        : undefined;
    const iban = typeof rawIban === "string" && rawIban.trim().length > 0 ? rawIban : null;
    return { ebAccountUid, name, product, currency, identificationHash, ...(iban !== null ? { iban } : {}) };
  });

  return { ebSessionId, accounts };
}

export type ConnectionStatus = "active" | "rejected";

export interface SessionAuthorization {
  status: ConnectionStatus;
  consentValidUntil: Date;
}

/** Maps a `GET /sessions/{id}` response body to the connection's real status and expiry (AC36). */
export function mapSessionStatusResponse(body: unknown): SessionAuthorization {
  const raw = requireObject(body, "GET /sessions/{id} response");
  const status = requireNonEmptyString(raw["status"], "GET /sessions/{id} response 'status'");
  const access = requireObject(raw["access"], "GET /sessions/{id} response 'access'");
  const validUntilRaw = requireNonEmptyString(
    access["valid_until"],
    "GET /sessions/{id} response 'access.valid_until'",
  );

  const consentValidUntil = new Date(validUntilRaw);
  if (Number.isNaN(consentValidUntil.getTime())) {
    throw new Error(
      `GET /sessions/{id} response 'access.valid_until' is not a valid date: ${validUntilRaw}`,
    );
  }

  return {
    status: status === "AUTHORIZED" ? "active" : "rejected",
    consentValidUntil,
  };
}
