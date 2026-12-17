import { expect,it } from 'vitest';
import { sanitize } from '../../supabase/functions/_shared/usage/sanitize.ts';
import { partCommentsBucket } from '../../supabase/functions/_shared/usage/buckets.ts';
it('usage CZĘŚCI accepts only coarse part kinds and count buckets, never text or category identity',()=>{
  for(const action of ['part_open','part_comment_edit'])expect(sanitize('detail_action',{action,part:'category',body:'Invented private text',categoryId:'11111111-1111-4111-8111-111111111111'})).toEqual({action,part:'category'});
  for(const choice of ['append','delete','cancel'])expect(sanitize('part_removed_with_comment',{choice,part:'category',comment:'Invented private text'})).toEqual({choice,part:'category'});
  for(const outcome of ['saved','deleted','abandoned'])expect(sanitize('flow_ended',{flow:'part_comment',from:'details',outcome,duration_ms:50,part:'remainder'})).toEqual({flow:'part_comment',from:'details',outcome,duration_ms:50,part:'remainder'});
  expect([0,1,2,300].map(partCommentsBucket)).toEqual(['0','1','2+','2+']);
  for(const part_comments of ['0','1','2+'])expect(sanitize('flow_ended',{flow:'split',part_comments})).toEqual({flow:'split',part_comments});
  expect(sanitize('detail_action',{action:'part_open',part:'11111111-1111-4111-8111-111111111111'})).toEqual({action:'part_open'});
});
