// The two values every Supabase client needs. Both are public by design (the publishable key
// only identifies the project; RLS and the session decide what a caller can do), but local
// values live in the git-ignored `.env.local` and production ones in the Vercel project
// settings. Names and placeholders: `.env.example`.
//
// No `NEXT_PUBLIC_` prefix on purpose: every client in this app runs on the server, so
// nothing here needs to reach a browser bundle.
export function supabaseEnv(): { url: string; key: string } {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    throw new Error("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be set (see .env.example)");
  }
  return { url, key };
}
