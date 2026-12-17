import { expect,it } from 'vitest';
import { connect } from '../support/real-household.ts';
it('independently diagnoses October JSON recordset input shape (read-only)',async()=>{
  const sql=connect();
  try {
    const [row]=await sql`select jsonb_typeof(${JSON.stringify([{month:10}])}::jsonb) kind`;
    console.log(`October JSON.stringify binding arrives as JSON ${row!.kind}, not array`);
    expect(row!.kind).toBe('string');
    await expect(sql`select * from jsonb_to_recordset(${JSON.stringify([{month:10}])}::jsonb) as x(month smallint)`)
      .rejects.toMatchObject({code:'22023'});
  } finally {await sql.end()}
});
