import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
// Static copy proof only. The real portal, phone geometry and segment navigation are e2e.
vi.mock('react-dom',async importOriginal=>({ ...await importOriginal<typeof import('react-dom')>(),createPortal:(children:ReactNode)=>children }));
import { SelectionBottomBar, SelectionTopBar } from '../../src/components/category-drawer/selection-bars.tsx';
import { BudgetBulkScreen } from '../../src/components/category-drawer/bulk-budget.tsx';
beforeAll(()=>{vi.stubGlobal('document',{body:{}});});
afterAll(()=>{vi.unstubAllGlobals();});
it('AC10: exact explanation precedes flag button and is absent in pin mode',()=>{
  // #216: the section „Spoza planu” is renamed „Nieplanowane”.
  const note='Jednorazowy wydatek nie liczy się do planu swojej kategorii — zobaczysz go osobno pod kategorią i w „Nieplanowane”. Plan na kolejny rok go pominie.';
  for(const mode of ['flag','pin'] as const) {
    const html=renderToStaticMarkup(createElement(BudgetBulkScreen,{mode,ids:[],load:{kind:'ready',data:{rows:[],sides:{},items:[]}},segment:null,onRetry:()=>{},onPin:async()=>null,onFlag:async()=>null,onClose:()=>{}})).replace(/\s+/g,' ');
    if(mode==='flag') { expect(html).toContain(note); expect(html.indexOf(note)).toBeLessThan(html.indexOf('data-bulk-save')); }
    else expect(html).not.toContain(note);
  }
});

it('AC8: exact short bottom label; narrowed top label and legacy default remain distinct', () => {
  const bottom=renderToStaticMarkup(createElement(SelectionBottomBar,{count:17,busy:false,onAssign:()=>{},onOwnTransfer:()=>{},onClear:()=>{},onEdit:()=>{}}));
  expect(bottom).toContain('Przypisz · 17'); expect(bottom).not.toContain('Przypisz kategorię');
  for(const narrowed of [false,true]) { const top=renderToStaticMarkup(createElement(SelectionTopBar,{count:17,busy:false,error:null,narrowed,onCancel:()=>{},onSelectAll:()=>{}})); expect(top).toContain(narrowed?'Zaznacz wszystkie':'Wszystkie bez kategorii'); expect(top).not.toContain(narrowed?'Wszystkie bez kategorii':'Zaznacz wszystkie'); }
});
