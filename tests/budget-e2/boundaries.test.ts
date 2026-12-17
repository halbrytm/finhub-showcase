import {execFileSync} from 'node:child_process';
import {expect,it} from 'vitest';
// AC59 is a boundary of the budget tasks, not a freeze of the shell: the shell may change after them (the top
// band's room, owner 2026-10-29). So it is checked across the budget work, base de0e729 to 989bee0 (the last
// budget deploy), and not against the file on disk.
it('AC59 app layout and shell are byte-identical to the task base',()=>{
 for(const file of ['src/app/(app)/layout.tsx','src/components/app-shell.tsx']){
 expect(execFileSync('git',['show',`989bee0:${file}`],{encoding:'utf8'})).toBe(execFileSync('git',['show',`de0e729:${file}`],{encoding:'utf8'}));
 }
});
it('boundaries no migrations or shared domain code changed except the usage catalogue',()=>{
 const changed=execFileSync('git',['diff','--name-only','de0e729','d6417c1','--','supabase/migrations','supabase/functions/_shared'],{encoding:'utf8'}).trim().split('\n');
 expect(changed).toEqual(['supabase/functions/_shared/usage/catalogue.ts']);
});
