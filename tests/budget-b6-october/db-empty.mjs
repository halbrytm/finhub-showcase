// Read-only: row counts of every budget_*/transaction_* table and the other tables the October
// tests write, on the LOCAL stack only. Prints table names and counts, never row contents.
import postgres from 'postgres';
const sql = postgres('postgresql://postgres:postgres@127.0.0.1:54322/postgres', { max: 1, onnotice: () => {} });
try {
  await sql.begin('read only', async (tx) => {
    const tables = await tx`select tablename from pg_tables where schemaname='public'
      and (tablename like 'budget_%' or tablename like 'transaction_%' or tablename in
      ('transactions','categories','activity_log','bank_connections')) order by tablename`;
    let nonEmpty = 0;
    for (const { tablename } of tables) {
      const [{ n }] = await tx.unsafe(`select count(*)::int n from public."${tablename}"`);
      if (n !== 0) nonEmpty++;
      console.log(`${tablename}: ${n}`);
    }
    const [{ users }] = await tx`select count(*)::int users from auth.users`;
    console.log(`auth.users: ${users}`);
    console.log(nonEmpty === 0 && users === 0 ? 'EMPTY' : `NOT EMPTY (${nonEmpty} tables, ${users} users)`);
  });
} finally { await sql.end(); }
