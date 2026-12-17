/** Regression for test transport: send an exact timestamp as text, never a JS Date. */
import {expect,it} from 'vitest';
import {connect} from '../rls/support.ts';
import {run,rpc,version} from './support.ts';
it('exact six-digit timestamp version roundtrips without JS Date precision loss',async()=>{
 const sql=await connect();try{await run(sql,async(tx,f)=>{
 await rpc(tx,f,f.part,'Test');
 const v=await version(tx,f,f.part);
 const [r]=await tx`select updated_at is distinct from ${v}::text::timestamptz mismatch from public.transaction_part_comments where transaction_id=${f.transactionId}`;
 expect(r!.mismatch).toBe(false);
 expect(await rpc(tx,f,f.part,'Update',v)).toMatchObject({body:'Update'});
 });}finally{await sql.end();}
});
