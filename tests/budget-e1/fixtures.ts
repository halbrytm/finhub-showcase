import { assembleBudgetMonth, type AssemblyInput } from '../../src/lib/budget/assemble.ts';
import { row } from '../budget-b5b1/fixtures.ts';
export { row };
export function input(): AssemblyInput {
  const names = ['Żywność i chemia','Wynagrodzenie','Fryzjer','Książki','Kino i koncerty','Wycofana','Bez planu'];
  return { month:'2027-06', today:'2027-06-15', currentMonth:'2027-06',plan:{id:'p',year:2027,status:'draft'},
    monthData:{rows:[],categories:names.map((name,i)=>({id:`c${i}`,name,active:i!==5,isOwnTransfer:false,colorGroup:'neutral'})),accounts:[],newIds:[],pendingIds:[]},
    sides:names.map((_,i)=>({category_id:`c${i}`,side:i===1?'przychody':'wydatki'})),
    lines:[['c0',300049],['c1',1400050],[null,60000],['c6',0]].map(([id,amount],i)=>({id:`l${i}`,kind:id===null?'drobne':'category',category_id:id as string|null,budget_line_months:Array.from({length:12},(_,m)=>({month:m+1,amount_minor:amount as number,refund_minor:0}))})),
    members:['c2','c3','c4'].map(category_id=>({category_id})),items:[],payments:[],refunds:[],pins:[],flags:[],itemRows:[],baseline:[] };
}
export function data(i=input()) {return assembleBudgetMonth(i);}
export const plans=[{year:2027,status:'draft' as const}];
