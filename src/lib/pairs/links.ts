import type { Supabase } from "@/lib/transakcje/merchant-state";

// What the lists need to say "↔ {other account}" under a paired row (sosna spec §4.5, AC31): for
// each transaction that is one side of a pair, the account of the other side. Read through the
// signed-in member's own session. Pairs are few (own transfers only), so they are read whole, in
// windows, rather than by a list of ids that would not fit a URL.

const PAGE = 1000;

interface PairRecord {
  debit_id: string;
  credit_id: string;
  debit: { account_id: string | null } | null;
  credit: { account_id: string | null } | null;
}

/** Transaction id → the account of the other side of its pair. A row not in a pair is absent. */
export async function readPartnerAccounts(supabase: Supabase): Promise<Record<string, string>> {
  const partners: Record<string, string> = {};
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("transaction_pairs")
      .select("debit_id, credit_id, debit:transactions!debit_id(account_id), credit:transactions!credit_id(account_id)")
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`transaction_pairs: ${error.message}`);
    const page = (data ?? []) as unknown as PairRecord[];
    for (const pair of page) {
      const debitAccount = pair.debit?.account_id ?? null;
      const creditAccount = pair.credit?.account_id ?? null;
      if (creditAccount !== null) partners[pair.debit_id] = creditAccount;
      if (debitAccount !== null) partners[pair.credit_id] = debitAccount;
    }
    if (page.length < PAGE) break;
  }
  return partners;
}
