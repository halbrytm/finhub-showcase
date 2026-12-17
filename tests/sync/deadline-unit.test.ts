/** #154 acceptance boundaries and injected-clock adversarial cases; no I/O. */
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { vi, describe, expect, it } from 'vitest';
import { requestTimeoutMs, runDeadlineFromEnv, postRunStepMayStart, sendMayStart, wasCutByDeadline } from '../../supabase/functions/_shared/eb/deadline.ts';
import { abandonCutoff, RUN_ABANDON_THRESHOLD_MS, orderConnectionsForRun, runSync, type SyncRunPorts, type ConnectionToSync } from '../../supabase/functions/_shared/eb/syncRun.ts';
import { errorClassOf } from '../../supabase/functions/_shared/health/errorClass.ts';
import { deliver, deliveryConfigFrom, type DeliveryPorts } from '../../supabase/functions/_shared/notify/deliver.ts';
import type { Notification } from '../../supabase/functions/_shared/notify/decide.ts';
import { authSecret, receiverPublic } from '../push-p1/decrypt.ts';
// Expectations are literal acceptance boundaries, not copies of helper constants.
describe('#154 D1/D6/D7/D8 boundaries', () => {
  it('D1: 30s ceiling, exact 5s floor, fractional remaining time', () => {
    for (const [left, wanted] of [[120000,30000],[30001,30000],[30000,30000],[29999,29999],[5000,5000],[5000.5,5000.5],[4999,null],[0,null],[-1,null]] as const)
      expect(requestTimeoutMs(left)).toBe(wanted);
  });
  it('D1: test override cannot lengthen the 120s production deadline', () => {
    for (const raw of [undefined, '', ' ', '0', '-1', '1.5', 'NaN', 'Infinity', '120001', '9007199254740992', '1e4', '5000ms']) expect(runDeadlineFromEnv(raw)).toBe(120000);
    expect(runDeadlineFromEnv('6500')).toBe(6500);
  });
  it('D2: full 30s timeouts and received error bodies remain bank errors', () => {
    expect(wasCutByDeadline({timeoutMs:30000,responseBodyArrived:false,remainingAfterMs:0})).toBe(false);
    expect(wasCutByDeadline({timeoutMs:6000,responseBodyArrived:true,remainingAfterMs:0})).toBe(false);
    expect(wasCutByDeadline({timeoutMs:6000,responseBodyArrived:false,remainingAfterMs:5000})).toBe(false);
    expect(wasCutByDeadline({timeoutMs:6000,responseBodyArrived:false,remainingAfterMs:4999})).toBe(true);
  });
  it('D6: post-run steps start through 125s inclusive, sends through 140s', () => {
    expect(postRunStepMayStart(124999)).toBe(true); expect(postRunStepMayStart(125000)).toBe(true);
    expect(postRunStepMayStart(125001)).toBe(false); expect(postRunStepMayStart(140000)).toBe(false);
    expect(sendMayStart(140000)).toBe(true); expect(sendMayStart(140001)).toBe(false);
  });
  it('D7: exact new label, not a prefix match, other labels unchanged', () => {
    expect(errorClassOf('time_budget /accounts/invented/balances')).toBe('synchronizacja nie zdążyła — dokończy następna');
    expect(errorClassOf('time_budget_extra /x')).toBe('nieznany błąd');
    expect(errorClassOf('network_error /x')).toBe('brak połączenia z bankiem');
    expect(errorClassOf('http_429 /x')).toBe('limit zapytań banku');
  });
  it('D8: abandon boundary is five minutes', () => {
    expect(RUN_ABANDON_THRESHOLD_MS).toBe(300000);
    expect(abandonCutoff(new Date('2030-01-01T00:10:00Z')).toISOString()).toBe('2030-01-01T00:05:00.000Z');
  });
});


function connection(id='first', last: string | null=null): ConnectionToSync {
  return { id, institutionName:'Lazur', consentValidUntil:new Date('2099-01-01'), lastSuccessfulSyncAt:last===null?null:new Date(last),
    accounts:[{id:`account-${id}`,ebAccountUid:`uid-${id}`,product:null,resumeContinuationKey:null,resumeDateFrom:null}] };
}
function memory(connections=[connection()]) {
  let elapsed=0;
  const claims:string[]=[]; const requests:{endpoint:string; timeout:number}[]=[];
  const finishes:Parameters<SyncRunPorts['finishRun']>[0][]=[];
  const holds:string[]=[]; const resumes:Parameters<SyncRunPorts['updateAccountResumeState']>[0][]=[];
  const ports:SyncRunPorts={
    now:()=>new Date('2030-01-01'),elapsedMs:()=>elapsed,
    markConnectionRejected: vi.fn(async () => {}),
    listActiveConnections:async()=>connections,markConnectionExpired:async()=>{},
    createRun:async()=> 'invented-run',finishRun:async p=>{finishes.push(p);},
    claimConnectionAccess:async id=>{claims.push(id);return {allowed:true};},
    fetchBalances:async p=>{requests.push({endpoint:'balances',timeout:p.timeoutMs});return {ok:true,body:{balances:[]},httpStatus:200};},
    fetchPage:async p=>{requests.push({endpoint:p.transactionStatus??'BOOK',timeout:p.timeoutMs});return {ok:true,body:{transactions:[]},httpStatus:200};},
    storeAccountBalances:async()=>{},storeRawPayload:async()=>({ok:true}),recordConnectionFailure:async()=>{},
    updateAccountResumeState:async p=>{resumes.push(p);},holdsEnabled:true,
    readPendingHolds:async p=>{holds.push(p.accountId);return [];},readHoldPools:async p=>{holds.push(p.accountId);return {holds:[],booked:[]};},
    pairHold:async()=>{},expireHolds:async()=>{},
  };
  return {ports,claims,requests,finishes,holds,resumes,setTime:(ms:number)=>{elapsed=ms;}};
}

describe('#154 injected clock and adversarial boundaries',()=>{
  it('D1/D3: no bank request or access at 4999ms remaining, even with frozen now',async()=>{
    const w=memory();w.setTime(115001);const result=await runSync(w.ports);
    expect(w.claims).toEqual([]);expect(w.requests).toEqual([]);expect(w.finishes).toHaveLength(1);
    expect(result.status).toBe('failed');expect(result.connectionOutcomes[0]!.failures).toEqual([{error_code:'time_budget',endpoint:'/accounts/uid-first/balances'}]);
  });
  it('D1: exactly 5s left starts balances with 5s timeout; cut account has no hold work',async()=>{
    const w=memory();w.setTime(115000);
    w.ports.fetchBalances=async p=>{w.requests.push({endpoint:'balances',timeout:p.timeoutMs});w.setTime(120000);return {ok:false,errorCode:'network_error'};};
    const result=await runSync(w.ports);
    expect(w.claims).toEqual(['first']);expect(w.requests).toEqual([{endpoint:'balances',timeout:5000}]);
    expect(w.holds).toEqual([]);expect(result.status).toBe('failed');
  });
  it('D2: no time for next page after storing previous page preserves its key, skips cut and untouched sibling holds',async()=>{
    const c=connection(); c.accounts.push({...c.accounts[0]!,id:'untouched',ebAccountUid:'uid-untouched'});
    const w=memory([c]);let pages=0;
    w.ports.fetchPage=async()=>{pages++;return {ok:true,body:{transactions:[],continuation_key:'keep-me'},httpStatus:200};};
    w.ports.storeRawPayload=async p=>{if(p.endpoint.endsWith('/transactions'))w.setTime(115001);return {ok:true};};
    const result=await runSync(w.ports);
    expect(pages).toBe(1);expect(result.pagesFetched).toBe(1);expect(w.resumes.at(-1)?.resumeContinuationKey).toBe('keep-me');
    expect(w.holds).toEqual([]);expect(result.connectionOutcomes[0]!.failures).toEqual([{error_code:'time_budget',endpoint:'/accounts/uid-first/transactions'}]);
  });
  it('D5: null first, oldest dates ascending, stable ties, no input mutation',()=>{
    const a=connection('a','2025-02-01'),b=connection('b'),c=connection('c','2025-01-01'),d=connection('d'),e=connection('e','2025-01-01');
    const input=[a,b,c,d,e];expect(orderConnectionsForRun(input).map(c=>c.id)).toEqual(['b','d','c','e','a']);expect(input).toEqual([a,b,c,d,e]);
  });
  it('D5: the bank actually skipped last time is first next run after the successful bank advances',async()=>{
    const a=connection('a'),b=connection('b');const first=memory([a,b]);
    // a finishes its booked chain; time spent storing it leaves no room for b (or a holds).
    first.ports.updateAccountResumeState=async()=>{first.setTime(116000);};
    const result=await runSync(first.ports);expect(first.claims).toEqual(['a']);expect(result.successfulConnectionIds).toEqual(['a']);
    a.lastSuccessfulSyncAt=new Date('2030-01-01');const second=memory([a,b]);await runSync(second.ports);expect(second.claims).toEqual(['b','a']);
  });
  it('D6 wiring: every post-run step uses the gate, skipped steps named, results precede them',()=>{
    // Wiring only: actual threshold behavior is asserted above; worker-cut HTTP test covers durability.
    const source=readFileSync(new URL('../../supabase/functions/sync/index.ts',import.meta.url),'utf8');
    for(const step of ['closed_month_categorisation','own_transfer_pairing','budget_drop_stale_hold_marks','sync_notifications'])
      expect(source).toContain(`postRunStepMayStartNow("${step}")`);
    expect(source).toContain('event: "sync post-run step skipped for time", step');
    expect(source.indexOf('await recordSuccessfulSync(')).toBeLessThan(source.indexOf('if (postRunStepMayStartNow('));
    expect(source.indexOf('.update({ without_merchant_count:')).toBeLessThan(source.indexOf('if (postRunStepMayStartNow('));
    expect(source).toContain('AbortSignal.timeout(SYNC_PUSH_TIMEOUT_MS)');
    expect(source).toContain('const SYNC_PUSH_TIMEOUT_MS = 5_000');
    expect(source).toContain('mayStartSend: () => sendMayStart(elapsedMs())');
  });
  it('D8 comment cites the measured kill, not a placeholder',()=>{
    const source=readFileSync(new URL('../../supabase/functions/_shared/eb/syncRun.ts',import.meta.url),'utf8');
    const comment=source.slice(source.lastIndexOf('/**',source.indexOf('export const RUN_ABANDON_THRESHOLD_MS')),source.indexOf('export const RUN_ABANDON_THRESHOLD_MS'));
    expect(comment).toContain('150 s');expect(comment).not.toContain('PLACEHOLDER');
  });
});

async function sendWorld() {
  const {privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
  const config=await deliveryConfigFrom({vapidPrivateJwk:JSON.stringify(privateKey.export({format:'jwk'})),vapidSubject:'mailto:invented@example.invalid',extraOrigins:undefined});
  let elapsed=139999;const claims:string[]=[];const sends:string[]=[];const logs:string[]=[];
  const ports:DeliveryPorts={
    now:()=>new Date('2030-01-01'),notificationsEnabled:async()=>true,
    claimOccurrence:async n=>{claims.push(n.occurrenceKey);return true;},
    listSubscriptions:async()=>['one','two'].map(id=>({id,endpoint:`https://web.push.apple.com/${id}`,p256dh:receiverPublic,auth:authSecret})),
    subscriptionExists:async()=>true,post:async p=>{sends.push(p.url);elapsed=140001;return 201;},
    deleteSubscription:async()=>{},stampSuccess:async()=>{},log:e=>{logs.push(e);},mayStartSend:()=>sendMayStart(elapsed),
  };
  const notifications:Notification[]=['first','next'].map(occurrenceKey=>({userId:'invented-member',kind:'new_rows',occurrenceKey,payload:{title:'FinHub',body:'Invented test',path:'/transakcje',kind:'new_rows'}}));
  return {config,ports,claims,sends,logs,notifications,setTime:(ms:number)=>{elapsed=ms;}};
}
describe('#154 D6 sends',()=>{
  it('stops the next device send and next occurrence after 140s',async()=>{
    const w=await sendWorld();const result=await deliver(w.notifications,w.ports,w.config);
    expect(w.sends).toHaveLength(1);expect(w.claims).toEqual(['first']);expect(result.sent).toBe(1);expect(result.errors).toBe(0);
    expect(w.logs).toContain('notify: out of time, sends stopped');
  });
  it('past 140s claims nothing; without the optional gate scheduled checks remain unlimited',async()=>{
    const w=await sendWorld();w.setTime(140001);await deliver(w.notifications,w.ports,w.config);expect(w.claims).toEqual([]);expect(w.sends).toEqual([]);
    delete w.ports.mayStartSend;await deliver(w.notifications,w.ports,w.config);expect(w.claims).toEqual(['first','next']);expect(w.sends).toHaveLength(4);
  });
  it('rechecks after slow subscription lookup before the first send',async()=>{
    const w=await sendWorld();const list=w.ports.listSubscriptions;
    w.ports.listSubscriptions=async id=>{w.setTime(140001);return list(id);};
    await deliver(w.notifications,w.ports,w.config);expect(w.sends).toEqual([]);expect(w.claims).toEqual(['first']);
  });
});

describe('#154 D6 strict send-start boundary',()=>{
  it('does not start an HTTP send when request construction crosses 140s',async()=>{
    const w=await sendWorld();
    // Building/signing/encrypting the push request is asynchronous work between admission
    // and post(). Model its elapsed time at the payload builder's clock read, after
    // subscription validation, without sleeping or relying on machine speed.
    w.ports.now=()=>{w.setTime(140001);return new Date('2030-01-01');};
    await deliver(w.notifications,w.ports,w.config);
    expect(w.sends, 'D6: no send may START past 140s, even if building it began earlier').toEqual([]);
  });
});
