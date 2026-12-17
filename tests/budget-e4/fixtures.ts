import type {PlanGridData,GridItemRecord} from '../../src/lib/budget/plan-grid';
export const months=(amountMinor=10000)=>Array.from({length:12},()=>({amountMinor,refundMinor:0,edited:false,refundEdited:false}));
export function data():PlanGridData{return {planId:'p',year:2027,status:'draft',years:[2026,2027],categories:[
 {id:'food',name:'Żywność',active:true,colorGroup:'codzienne'}, {id:'health',name:'Zdrowie',active:true,colorGroup:'osobiste'},
 {id:'salary',name:'Wynagrodzenie',active:true,colorGroup:'przychody'}, {id:'outside',name:'Firmowe',active:true,colorGroup:'neutral'}],
 sides:[['food','wydatki'],['health','wydatki'],['salary','przychody'],['outside','poza_planem']],members:[],memberTotals:[],previousItems:[],items:[],lines:[
 {id:'food-line',kind:'category',categoryId:'food',mode:'average',refund:null,months:months(300000)},
 {id:'health-line',kind:'category',categoryId:'health',mode:'average',refund:{percent:80,delay:1},months:months(40000).map(m=>({...m,refundMinor:32000}))},
 {id:'salary-line',kind:'category',categoryId:'salary',mode:'average',refund:null,months:months(900000)}]};}
export function item(id:string,overrides:Partial<GridItemRecord>={}):GridItemRecord{return {id,name:id,kind:'wydatek',categoryId:'food',suggestion:false,payments:[{month:1,amountMinor:80000}],refunds:[],...overrides};}
