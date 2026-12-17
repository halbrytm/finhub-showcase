/** Acceptance-led CZĘŚCI UI steps 3.1–3.3. No database, invented values. */
import { describe, expect, it } from 'vitest';
import { buildCzesciSave, evaluateCzesci, pieceBlock, type BudgetContext, type EditorOrigin, type EditorState } from '../../supabase/functions/_shared/transactions/czesci-edit.ts';
const version = '2026-11-01T10:00:00Z';
const origin: EditorOrigin = { amountMinor: 10000, remainderCategoryId: 'r', parts: [{ categoryId:'a', amountMinor:3000 }, { categoryId:'b', amountMinor:2000 }], pieces: {
  a:{comment:{body:'Invented A',updatedAt:version},place:'pin',itemId:'item-a'},
  b:{comment:{body:'Invented B',updatedAt:version},place:'one_off',itemId:null},
} };
const budget:BudgetContext={year:2026,hasPlan:true,outsideTotals:false,sides:{a:'wydatki',b:'wydatki',r:'przychody',c:'wydatki',x:'poza_planem'},categories:Object.fromEntries(['a','b','r','c','x','own','cash'].map(id=>[id,{isOwnTransfer:id==='own',countsInTotals:id!=='cash'}]))};
const fresh=():EditorState=>({remainderCategoryId:'r',rows:[{key:'A',from:'a',categoryId:'a',text:'30,00'},{key:'B',from:'b',categoryId:'b',text:'20,00'}]});
const payload=(s:EditorState)=>buildCzesciSave(s,origin,budget);

describe('CZĘŚCI AC28–33: arithmetic, changed fields, payload',()=>{
  it('AC28 untouched or formatting-only amounts cannot save',()=>{
    const s=fresh();expect(evaluateCzesci(s,origin,budget)).toMatchObject({changed:false,canSave:false,remainderMinor:5000});expect(payload(s)).toBeNull();
    s.rows=s.rows.map(r=>({...r,text:r.from==='a'?'030.0':'20'}));expect(payload(s)).toBeNull();
  });
  it('AC33 amount changes send structure and expected original amount, no untouched comments or marks',()=>{
    const s=fresh();s.rows=[{...s.rows[0]!,text:'31,25'},s.rows[1]!];
    expect(payload(s)).toEqual({structure:{expectedAmountMinor:10000,remainderCategoryId:'r',parts:[{categoryId:'a',from:'a',amountMinor:3125},{categoryId:'b',from:'b',amountMinor:2000}]},comments:[],budget:[],removed:[]});
  });
  for(const text of ['', '0', '0,00', '-1','abc','1,234','NaN','Infinity'])it(`AC30/32a invalid amount ${JSON.stringify(text)} cannot send`,()=>{
    const s=fresh();s.rows=[{...s.rows[0]!,text},s.rows[1]!];expect(payload(s)).toBeNull();
  });
  for(const [text,remainder,max] of [['80',0,[7999,1999]],['80,01',-1,[7999,1998]],['100',-2000,[7999,0]]] as const)it(`AC29/32 remainder nonpositive ${text} cannot save`,()=>{
    const s=fresh();s.rows=[{...s.rows[0]!,text},s.rows[1]!];expect(evaluateCzesci(s,origin,budget)).toMatchObject({canSave:false,remainderMinor:remainder,maxMinor:[...max]});expect(payload(s)).toBeNull();
  });
  it('a positive one-grosz remainder is valid',()=>{const s=fresh();s.rows=[{...s.rows[0]!,text:'79,99'},s.rows[1]!];expect(evaluateCzesci(s,origin,budget)).toMatchObject({remainderMinor:1,canSave:true});});
  it('AC28 comment-only save sends only changed trimmed text, never structure',()=>{const s=fresh();s.rows=[{...s.rows[0]!,comment:'  New A\n '},s.rows[1]!];expect(payload(s)).toEqual({structure:null,comments:[{part:'a',body:'New A'}],budget:[],removed:[]});});
  it('AC28 clearing a stored comment sends an empty body',()=>{const s=fresh();s.rows=[{...s.rows[0]!,comment:' \t\n'},s.rows[1]!];expect(payload(s)?.comments).toEqual([{part:'a',body:''}]);});
  it('unchanged visible text after trimming is not resent',()=>{const s=fresh();s.rows=[{...s.rows[0]!,comment:' Invented A\n'},s.rows[1]!];expect(payload(s)).toBeNull();});
  it('AC31 missing pin target refuses save; choosing an item sends only budget',()=>{const s=fresh();s.remainder={place:'pin',itemId:null};expect(payload(s)).toBeNull();s.remainder.itemId='new-item';expect(payload(s)).toEqual({structure:null,comments:[],budget:[{part:null,place:'pin',itemId:'new-item'}],removed:[]});});
  it('AC31 an extra part set to „Przypięta do pozycji” with no item refuses save (not only the remainder)',()=>{const s=fresh();s.rows=[s.rows[0]!,{...s.rows[1]!,place:'pin',itemId:null}];expect(evaluateCzesci(s,origin,budget).pieces[1]).toMatchObject({pinMissing:true});expect(evaluateCzesci(s,origin,budget).canSave).toBe(false);expect(payload(s)).toBeNull();s.rows=[s.rows[0]!,{...s.rows[1]!,place:'pin',itemId:'item-b'}];expect(payload(s)?.budget).toEqual([{part:'b',place:'pin',itemId:'item-b'}]);});
  it('AC28 changing mark to line or one-off sends no obsolete item id',()=>{const s=fresh();s.rows=[{...s.rows[0]!,place:'line',itemId:'item-a'},s.rows[1]!];expect(payload(s)?.budget).toEqual([{part:'a',place:'line',itemId:null}]);});
  it('AC23 swap preserves identity; untouched comments/marks are moved by SQL, never re-sent',()=>{const s=fresh();s.rows=[{...s.rows[0]!,categoryId:'b'},{...s.rows[1]!,categoryId:'a'}];expect(payload(s)).toEqual({structure:{expectedAmountMinor:10000,remainderCategoryId:'r',parts:[{categoryId:'b',from:'a',amountMinor:3000},{categoryId:'a',from:'b',amountMinor:2000}]},comments:[],budget:[],removed:[]});expect(evaluateCzesci(s,origin,budget).pieces).toMatchObject([{comment:'Invented A',place:'pin',itemId:'item-a'},{comment:'Invented B',place:'one_off'}]);});
  it('changed comment after category move addresses the NEW category',()=>{const s=fresh();s.rows=[{...s.rows[0]!,categoryId:'c',comment:'Moved draft'},s.rows[1]!];expect(payload(s)?.comments).toEqual([{part:'c',body:'Moved draft'}]);});
  it('AC33 every category, comment and budget change is in the SAME payload',()=>{const s=fresh();s.rows=[{...s.rows[0]!,categoryId:'c',text:'31',comment:' New ',place:'one_off'},s.rows[1]!];expect(payload(s)).toMatchObject({structure:{parts:[{categoryId:'c',from:'a',amountMinor:3100},{categoryId:'b',from:'b',amountMinor:2000}]},comments:[{part:'c',body:'New'}],budget:[{part:'c',place:'one_off',itemId:null}]});});
  it('500 codepoints after trimming accepted; 501 never sent',()=>{const s=fresh();s.remainder={comment:`  ${'🧪'.repeat(500)}\n`};expect(payload(s)?.comments[0]?.body).toBe('🧪'.repeat(500));s.remainder.comment='ł'.repeat(501);expect(payload(s)).toBeNull();});
  it('AC47 no second part, unchanged unsplit transaction cannot save',()=>{expect(buildCzesciSave({remainderCategoryId:'r',rows:[]},{amountMinor:10000,remainderCategoryId:'r',parts:[]},budget)).toBeNull();});
  for(const place of ['pin','one_off'] as const)it(`AC48 whole ${place} stays on remainder when split`,()=>{const o={amountMinor:10000,remainderCategoryId:'r',parts:[],remainderPiece:{comment:null,place,itemId:place==='pin'?'item-a':null}};const s={remainderCategoryId:'r',rows:[{key:'new',from:null,categoryId:'a',text:'10'}]};expect(evaluateCzesci(s,o,budget).remainderPiece.place).toBe(place);expect(buildCzesciSave(s,o,budget)?.budget).toEqual([]);});
});

describe('CZĘŚCI §4.2 budget rulings',()=>{
  it.each([['own','outside_totals'],['cash','outside_totals'],['x','outside_plan'],[null,'no_category']] as const)('AC27 %s is blocked for %s',(id,reason)=>expect(pieceBlock(id,budget)).toBe(reason));
  it('excluded or paired is outside totals',()=>expect(pieceBlock('a',{...budget,outsideTotals:true})).toBe('outside_totals'));
  it('no annual plan is NOT a piece block (cross-year pin is possible)',()=>expect(pieceBlock('a',{...budget,hasPlan:false,sides:{}})).toBeNull());
  it('category chosen into outside plan drops marker; already-blocked stored pin remains',()=>{const s=fresh();s.rows=[{...s.rows[0]!,categoryId:'x'},s.rows[1]!];expect(evaluateCzesci(s,origin,budget).pieces[0]).toMatchObject({block:'outside_plan',place:'line',itemId:null,placeChanged:false});expect(evaluateCzesci(fresh(),origin,{...budget,sides:{...budget.sides,a:'poza_planem'}}).pieces[0]).toMatchObject({block:'outside_plan',place:'pin',itemId:'item-a'});});
});

describe('CZ8 payloads from §4.2 and §7',()=>{
  it('unchanged stored text Dopisz uses removed append only, once',()=>{const s=fresh();s.rows=[s.rows[1]!];s.removed=[{part:'a',comment:'append',seenUpdatedAt:version}];expect(payload(s)).toMatchObject({removed:[{part:'a',comment:'append',seenUpdatedAt:version}],comments:[]});});
  it('changed visible Dopisz deletes old version and sends the visible draft once',()=>{const s=fresh();s.rows=[s.rows[1]!];s.removed=[{part:'a',comment:'delete',seenUpdatedAt:version}];s.appended=[{part:'a',body:' New visible '}];expect(payload(s)).toMatchObject({removed:[{part:'a',comment:'delete',seenUpdatedAt:version}],comments:[{part:'a',body:'New visible'}]});});
  it('newly typed text Dopisz sends text, without invented stored version',()=>{const s=fresh();s.rows=[s.rows[1]!];s.appended=[{part:'c',body:'Typed only here'}];expect(payload(s)?.comments).toEqual([{part:'c',body:'Typed only here'}]);});
  it('delete sends removal/version and no comment body',()=>{const s=fresh();s.rows=[s.rows[1]!];s.removed=[{part:'a',comment:'delete',seenUpdatedAt:version}];expect(payload(s)?.comments).toEqual([]);expect(payload(s)?.removed).toEqual(s.removed);});
  it('§8 remove A / re-add A keeps pending text addressed to new A',()=>{const s=fresh();s.rows=[s.rows[1]!,{key:'new',from:null,categoryId:'a',text:'15'}];s.removed=[{part:'a',comment:'delete',seenUpdatedAt:version}];s.appended=[{part:'a',body:'Re-added text'}];expect(payload(s)).toMatchObject({structure:{parts:[{categoryId:'b',from:'b',amountMinor:2000},{categoryId:'a',from:null,amountMinor:1500}]},comments:[{part:'a',body:'Re-added text'}]});});
});

it('CZ8 typed on a NEW row then Dopisz: pending text alone is a change and must be saveable',()=>{
  const s=fresh();s.appended=[{part:'c',body:'New row draft to retain'}];
  expect(evaluateCzesci(s,origin,budget)).toMatchObject({changed:true,canSave:true});
  expect(payload(s)).toEqual({structure:null,comments:[{part:'c',body:'New row draft to retain'}],budget:[],removed:[]});
});
it('usage §CZĘŚCI 3.2: deleting a stored part comment counts as one comment changed in that save',()=>{
  const s=fresh();s.rows=[s.rows[1]!];s.removed=[{part:'a',comment:'delete',seenUpdatedAt:version}];
  expect(evaluateCzesci(s,origin,budget).commentsChanged).toBe(1);
});

it('AC47 / §4.2 CZ7: changing only the unsplit remainder category still cannot save until a second part is added',()=>{
  const unsplit:EditorOrigin={amountMinor:10000,remainderCategoryId:'r',parts:[]};
  const state:EditorState={remainderCategoryId:'c',rows:[]};
  expect(evaluateCzesci(state,unsplit,budget).canSave).toBe(false);
  expect(buildCzesciSave(state,unsplit,budget)).toBeNull();
});
