import {test,expect,type Page} from '@playwright/test';
import postgres from 'postgres';
import {mkdirSync} from 'node:fs';
import {DB_URL,STATE_PATHS,gotoHydrated,resetHousehold,fixtures,sessionCookies,storageState} from './_support';
import {seedPlanFrame} from './_support/plan';
const sql=postgres(DB_URL,{prepare:false,onnotice:()=>{}});let f:Awaited<ReturnType<typeof seedPlanFrame>>;
const OUT=process.env.FINHUB_SHOT_DIR??'';
test.use({locale:'pl-PL',timezoneId:'Europe/Warsaw',storageState:STATE_PATHS.member});
test.beforeEach(async()=>{await resetHousehold();f=await seedPlanFrame(sql);});
test.afterAll(async()=>{await sql.end();});
const cell=(page:Page,key='food',m=1)=>page.locator(`[data-row="line:${f.cats[key]}"][data-month="${m}"]`);
async function open(page:Page){await gotoHydrated(page,`/plan/${f.year}`);await expect(page.getByRole('grid')).toBeVisible();}
async function approve(){await sql.begin(async tx=>{await tx`select set_config('request.jwt.claims',${JSON.stringify({sub:fixtures().member.id,aal:'aal2'})},true)`;await tx`set local role authenticated`;await tx`select public.budget_approve(${f.plan},2)`;});}
async function shot(page:Page,name:string){if(!OUT)return;mkdirSync(OUT,{recursive:true});await page.evaluate(async()=>{await document.fonts.ready;});await page.screenshot({path:`${OUT}/${name}.png`,animations:'disabled'});}
async function drag(page:Page,key='fuel',from=3,to=6){await cell(page,key,from).click();const handle=cell(page,key,from).locator('[role=presentation]');const a=await handle.boundingBox(),b=await cell(page,key,to).boundingBox();if(!a||!b)throw Error('missing drag cells');await page.mouse.move(a.x+a.width/2,a.y+a.height/2);await page.mouse.down();await page.mouse.move(b.x+b.width/2,b.y+b.height/2,{steps:10});await page.mouse.up();}

test('AC57/58 wide twelve-month grid; AC2 typed edit reloads; AC57a selection, keyboard undo/redo; AC5 approved edit',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 await expect(page.getByRole('grid').locator('[role=row]').first().locator('[data-col]')).toHaveCount(13);await expect(cell(page)).toHaveText('−3 000');
 await cell(page).dblclick();await page.getByRole('textbox',{name:'Sty: kwota'}).fill('3100');await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&!!r.request().headers()['next-action']),page.keyboard.press('Enter')]);await expect(cell(page)).toHaveAttribute('aria-selected','true');await expect(cell(page)).toHaveText('−3 100');
 await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&!!r.request().headers()['next-action']),page.keyboard.press('Control+z')]);await expect(cell(page)).toHaveText('−3 000');await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&!!r.request().headers()['next-action']),page.keyboard.press('Control+Shift+z')]);await expect(cell(page)).toHaveText('−3 100');await page.reload();await expect(cell(page)).toHaveText('−3 100');
 await approve();await page.reload();await expect(page.getByText('zatwierdzony',{exact:true})).toBeVisible();await cell(page,'salary').dblclick();await page.getByRole('textbox',{name:'Sty: kwota'}).fill('9100');await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&!!r.request().headers()['next-action']),page.keyboard.press('Enter')]);await page.reload();await expect(cell(page,'salary')).toHaveText('+9 100');
});
test('AC57b real pointer drag, success toast and one-click undo; mixed item inert and suggestions grey',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);await drag(page);await expect(page.getByRole('status')).toContainText('3 miesięcy (kwi–cze)');await expect(cell(page,'fuel',4).locator('.bg-new-ink')).toHaveCount(1);await page.getByRole('button',{name:'Cofnij',exact:true}).click();await expect(page.getByRole('status')).toHaveCount(0);
 await page.locator(`[data-row="item:${f.items.suggestion}"][data-month="4"]`).dblclick();await expect(page.getByRole('textbox')).toHaveCount(0);
});
test('pinned month header and hover row/column',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);await page.getByRole('button',{name:'Rozwiń Drobne wydatki'}).click();await page.evaluate(()=>window.scrollTo(0,250));
 const header=page.getByRole('grid').locator('[role=row]').first();await expect.poll(async()=>Math.round((await header.boundingBox())!.y)).toBe(0);
 await cell(page,'kids',9).hover();expect(await cell(page,'kids',9).evaluate(e=>getComputedStyle(e).backgroundImage)).not.toBe('none');expect(await cell(page,'food',9).evaluate(e=>getComputedStyle(e).backgroundImage)).not.toBe('none');expect(await cell(page,'kids',8).evaluate(e=>getComputedStyle(e).backgroundImage)).not.toBe('none');
});
test('AC57c both net rows remain pinned with shadow until grid end',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);await page.getByRole('button',{name:'Rozwiń Drobne wydatki'}).click();
 const net=page.getByText('Netto miesiąca',{exact:true}).locator('..').locator('..');const cumulative=page.getByText('Narastająco',{exact:true}).locator('..').locator('..');
 for(const row of [net,cumulative]){const b=await row.boundingBox();expect(b!.y).toBeGreaterThan(0);expect(b!.y+b!.height).toBeLessThanOrEqual(900);}
 expect(Math.round((await cumulative.boundingBox())!.y+(await cumulative.boundingBox())!.height)).toBe(900);
 await expect.poll(()=>net.evaluate(e=>getComputedStyle(e).boxShadow)).not.toBe('none');await page.evaluate(()=>window.scrollTo(0,document.body.scrollHeight));await expect.poll(()=>net.evaluate(e=>getComputedStyle(e).boxShadow)).toBe('none');
});
test('phone sideways scroll keeps names visible and tap opens numeric editor',async({page},info)=>{
 test.skip(info.project.name!=='webkit-iphone');await open(page);await page.evaluate(()=>window.scrollTo(600,0));expect(await page.evaluate(()=>window.scrollX)).toBeGreaterThan(300);
 const label=page.locator(`#plan-row-${f.cats.food} [data-plan-label]`);expect((await label.boundingBox())!.x).toBeGreaterThanOrEqual(0);await cell(page,'food',8).tap();await expect(page.getByRole('textbox',{name:'Sie: kwota'})).toHaveAttribute('inputmode','decimal');
 // 16 px on the phone: iOS zooms on focus below it (owner 2026-11-01); the laptop keeps W1's 12.5 px.
 expect(await page.getByRole('textbox',{name:'Sie: kwota'}).evaluate(e=>parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(16);await shot(page,'W1-phone-sideways');
});
test('W1c expansion survives reload; blocked storage does not break toggle',async({page})=>{
 await open(page);await page.getByRole('button',{name:'Rozwiń Drobne wydatki'}).click();await expect(page.getByText(`${f.year-1}: −1 240`,{exact:true})).toBeVisible();await page.reload();await expect(page.getByRole('button',{name:'Zwiń Drobne wydatki'})).toBeVisible();
 await page.addInitScript(()=>{Storage.prototype.setItem=()=>{throw new Error('invented storage denial');};});await page.reload();await page.getByRole('button',{name:'Zwiń Drobne wydatki'}).click();await expect(page.getByRole('button',{name:'Rozwiń Drobne wydatki'})).toBeVisible();
});
test('E4-a B1 existing year link opens grid and Back returns to month',async({page})=>{
 await gotoHydrated(page,`/miesiac/budzet?miesiac=${f.year}-01`);await page.getByRole('link',{name:'Plan roku ›'}).click();await expect(page).toHaveURL(`/plan/${f.year}`);await page.getByRole('button',{name:'FinHub',exact:true}).click();await expect(page).toHaveURL(new RegExp(`/miesiac/budzet\\?miesiac=${f.year}-01`));
});
test('route guard refuses outsider and aal1 member before grid data',async({browser})=>{
 for(const [role,aal,target] of [['outsider','aal2','/brak-dostepu'],['member','aal1','/login']] as const){const context=await browser.newContext({storageState:storageState(await sessionCookies(role,aal))});const page=await context.newPage();await page.goto(`/plan/${f.year}`);await expect(page).toHaveURL(new RegExp(target));await expect(page.getByRole('grid')).toHaveCount(0);await context.close();}
});
test('frame shots W1 draft/approved/drag, W1c and W1d, B1',async({page},info)=>{
 test.skip(!OUT||info.project.name!=='webkit-desktop-planning');test.setTimeout(90000);await open(page);await expect(page.locator(`[data-row="item:${f.items.holiday}"][data-month="2"]`)).toHaveText('−800');await shot(page,'W1-s4IVF-draft');await drag(page);await expect(page.getByRole('status')).toBeVisible();await shot(page,'W1-drag-toast');await page.getByRole('button',{name:'Cofnij',exact:true}).click();await page.getByRole('button',{name:'Rozwiń Drobne wydatki'}).click();await shot(page,'W1c-Ji1bV-expanded');
 await approve();await page.reload();await shot(page,'W1-approved');await sql.begin(async tx=>{await tx`set local session_replication_role=replica`;const it=crypto.randomUUID();await tx`insert into public.budget_items(id,plan_id,name,kind,category_id) values (${it},${f.plan},'Premia roczna','wplyw',${f.cats.salary!})`;await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${it},4,500000)`;await tx`update public.budget_plans set status='approved',approved_at=now(),approved_by=${fixtures().member.id} where id=${f.plan}`;});await page.reload();await page.getByRole('button',{name:/POZA PLANEM/}).click();await page.getByRole('button',{name:'Zwiń Drobne wydatki'}).click();await page.evaluate(()=>window.scrollTo({top:document.body.scrollHeight,behavior:'instant'}));await expect(page.getByText('PRZYCHODY · POZYCJE',{exact:true})).toBeInViewport();await expect(page.getByText('Firmowe',{exact:true})).toBeInViewport();await shot(page,'W1d-YnrwE-expanded');await gotoHydrated(page,`/miesiac/budzet?miesiac=${f.year}-01`);await shot(page,'B1-pxP5T-plan-roku');
});

// E5 extends this screen's spec (not a task-named browser suite). Writes and database invariants
// are tested in tests/budget-e5; here: panel hosting, actual field errors, modal navigation, shots.
async function action(page:Page,doIt:()=>Promise<unknown>){await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'&&!!r.request().headers()['next-action']),doIt()]);}
async function closePanel(page:Page){await page.getByRole('dialog').getByRole('button',{name:'Zamknij',exact:true}).click();}
// Round 1b (Claude verifier) split the draft's one W2+W5 test in two, so that a W5 failure cannot hide W2's checks.
test('E5 W2 settings entry points, refusals, field errors; W2 phone full-screen; frame shots',async({page},info)=>{
 test.setTimeout(90000);await open(page);const suffix=info.project.name==='webkit-iphone'?'phone':'wide';
 await page.getByRole('button',{name:'Ustawienia: Żywność i chemia',exact:true}).click();
 const panel=page.getByRole('dialog');await expect(panel).toHaveAccessibleName('Ustawienia: Żywność i chemia');
 const box=(await panel.boundingBox())!,vp=page.viewportSize()!;expect(Math.round(box.width)).toBe(suffix==='phone'?vp.width:400);expect(Math.round(box.height)).toBe(vp.height);
 // #174 D3 (verifier): an unrefunded Wydatki line keeps the section's note and an enabled „Przenieś”.
 const drobneSection=panel.getByRole('region',{name:'Drobne wydatki',exact:true});
 await expect(drobneSection.getByText('Linia stoi osobno.',{exact:false})).toBeVisible();await expect(drobneSection.getByRole('button',{name:'Przenieś do Drobnych wydatków',exact:true})).toBeEnabled();await expect(drobneSection.getByText('Najpierw wyłącz zwrot',{exact:true})).toHaveCount(0);
 await shot(page,`E5-W2-expense-${suffix}`);await closePanel(page);
 // #174 re-expressed (verifier): the words now appear twice in this panel — STRONA KATEGORII's lock and
 // DROBNE WYDATKI's (D3) — so each is asserted in its own section rather than anywhere in the panel.
 await page.getByRole('button',{name:'Ustawienia: Zdrowie i uroda',exact:true}).click();await expect(panel.getByRole('region',{name:'Strona kategorii',exact:true}).getByText('Najpierw wyłącz zwrot',{exact:true})).toBeVisible();
 // The przychody side's radio has been labelled „Wpływy” since #193/#194 (b178d44); this line still said
 // „Przychody” and was masked by the selector above failing first. Same option, both counted sides off.
 await expect(panel.getByRole('radio',{name:'Wpływy',exact:true})).toBeDisabled();await expect(panel.getByRole('radio',{name:'Poza planem',exact:true})).toBeDisabled();
 await expect(drobneSection.getByText('Najpierw wyłącz zwrot',{exact:true})).toBeVisible();await expect(drobneSection.getByText('Linia stoi osobno.',{exact:false})).toHaveCount(0);await expect(drobneSection.getByRole('button',{name:'Przenieś do Drobnych wydatków',exact:true})).toBeDisabled();
 await shot(page,`E5-W2-m9TQJe-refunded-${suffix}`);
 // #265 (modern-web-guidance ime-safe-enter-submit): an Enter that ends an IME composition does not commit; a plain Enter does.
 await page.getByLabel('Ile wraca',{exact:true}).fill('101');await page.getByLabel('Ile wraca',{exact:true}).dispatchEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true});await expect(page.getByText('Wpisz liczbę od 0 do 100',{exact:true})).toHaveCount(0);
 await page.getByLabel('Ile wraca',{exact:true}).press('Enter');await expect(page.getByText('Wpisz liczbę od 0 do 100',{exact:true})).toBeVisible();
 await page.getByLabel('Ile wraca',{exact:true}).fill('101');await page.getByLabel('Ile wraca',{exact:true}).blur();await expect(page.getByText('Wpisz liczbę od 0 do 100',{exact:true})).toBeVisible();await expect(page.getByLabel('Ile wraca',{exact:true})).toHaveAttribute('aria-invalid','true');
 await page.getByLabel('Ile wraca',{exact:true}).fill('80');await page.getByLabel('Po ilu miesiącach',{exact:true}).fill('7');await page.getByLabel('Po ilu miesiącach',{exact:true}).blur();await expect(page.getByText('Wpisz liczbę od 0 do 6',{exact:true})).toBeVisible();await closePanel(page);
 await page.getByRole('button',{name:'Rozwiń Drobne wydatki'}).click();await page.getByRole('button',{name:'Ustawienia: Prezenty',exact:true}).click();await expect(panel.getByText('Najpierw wyjmij z Drobnych wydatków',{exact:true})).toBeVisible();await shot(page,`E5-W2-member-${suffix}`);await closePanel(page);
 await page.getByRole('button',{name:/POZA PLANEM/}).click();await page.getByRole('button',{name:'Ustawienia: Firmowe',exact:true}).click();await expect(panel.getByRole('radio',{name:'Wydatki',exact:true})).toBeEnabled();await shot(page,`E5-W2-outside-${suffix}`);await action(page,()=>panel.getByRole('radio',{name:'Wydatki',exact:true}).click());await expect(panel.getByText('JAK WYPEŁNIĆ MIESIĄCE',{exact:true})).toBeVisible();await closePanel(page);
});
test('E5 W5 new item from „+ Pozycja” (category, payment, next-year refund) and edit from the name; phone full screen',async({page},info)=>{
 test.setTimeout(90000);await open(page);const suffix=info.project.name==='webkit-iphone'?'phone':'wide';const panel=page.getByRole('dialog');const vp=page.viewportSize()!;
 // W5 frame's invented input, refund in next January. Both projects exercise the same form.
 await page.locator('[data-track="plan-new-item"]').first().click();await expect(panel).toHaveAccessibleName('Nowa pozycja');expect(Math.round((await panel.boundingBox())!.width)).toBe(suffix==='phone'?vp.width:400);
 await page.getByLabel('NAZWA',{exact:true}).fill('Obóz Zosi');await panel.getByRole('button',{name:/^KATEGORIA /}).click();
 // The category screen must be what the member sees and touches, not drawn under the panel.
 const pick=page.getByRole('button',{name:'Zajęcia dzieci',exact:true});await pick.scrollIntoViewIfNeeded();await shot(page,`E5-W5-category-sheet-${suffix}`);
 expect(await pick.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),'category button is the topmost element at its own centre').toBe(true);
 await pick.click({timeout:5000});
 await page.getByRole('button',{name:'Dodaj płatność',exact:true}).click();
 // Round 5 (owner via /pm-cpo): the wide layout picks from a dropdown under the field, the phone from the sheet.
 // Standard wave B (AC11, AC50): the phone's month sheet is the Sheet primitive and leaves only after its exit; it is
 // modal until then, so the amount is typed once it is gone.
 if(suffix==='wide')await page.getByRole('listbox',{name:'Miesiąc płatności'}).getByRole('option',{name:'Lipiec',exact:true}).click();else{await page.getByRole('button',{name:`Lip ${f.year}`,exact:true}).click();await expect(page.getByRole('dialog',{name:'Miesiąc płatności'})).toHaveCount(0);}await page.getByLabel(/Kwota płatności/).fill('3200,00');await page.getByLabel(/Kwota płatności/).blur();
 await page.getByRole('button',{name:'Dodaj zwrot',exact:true}).click();
 if(suffix==='wide')await page.getByRole('listbox',{name:'Miesiąc zwrotu'}).getByRole('option',{name:`Styczeń ${f.year+1}`,exact:true}).click();else{await page.getByRole('button',{name:`Sty ${f.year+1}`,exact:true}).click();await expect(page.getByRole('dialog',{name:'Miesiąc zwrotu'})).toHaveCount(0);}await page.getByLabel(/Kwota zwrotu/).fill('1000,00');await page.getByLabel(/Kwota zwrotu/).blur();await shot(page,`E5-W5-WRJHd-new-${suffix}`);
 await action(page,()=>page.getByRole('button',{name:'Zapisz pozycję',exact:true}).click());await expect(panel).toHaveCount(0);
 await expect(page.locator(`[data-track="plan-item-name"]`).filter({hasText:'Obóz Zosi'})).toHaveCount(2);
});
test('E5 W5 edit opens from an item name with „Usuń pozycję”; phone full screen',async({page},info)=>{
 await open(page);const suffix=info.project.name==='webkit-iphone'?'phone':'wide';const panel=page.getByRole('dialog');const vp=page.viewportSize()!;
 await page.locator('[data-track="plan-item-name"]').filter({hasText:'Ferie'}).click();await expect(panel).toHaveAccessibleName('Edytuj pozycję');await expect(panel.getByRole('button',{name:'Usuń pozycję',exact:true})).toBeVisible();
 expect(Math.round((await panel.boundingBox())!.width)).toBe(suffix==='phone'?vp.width:400);await shot(page,`E5-W5-edit-${suffix}`);
});
// Standard wave B, AC66 (verifier, 2026-11-09): the plan screen has no tab bar, so the W5 form's toast stands 10 px above
// the panel's bottom edge, inside the panel. A save made offline is the cheapest failed save a browser can produce.
test('AC66: a failed save in the W5 panel shows its toast inside the panel, 10 px above its bottom edge',async({page,context},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 await page.locator('[data-track="plan-item-name"]').filter({hasText:`Ferie ${f.year}`}).click();
 const panel=page.getByRole('dialog',{name:'Edytuj pozycję'});await expect(panel).toBeVisible();
 await panel.getByLabel('NAZWA',{exact:true}).fill('Ferie offline');
 try{
  await context.setOffline(true);await panel.getByRole('button',{name:'Zapisz pozycję',exact:true}).click();
  const toast=page.getByRole('alert').filter({hasText:'Nie zapisano'});await expect(toast).toBeVisible();
  const vp=page.viewportSize()!;
  // After its 350 ms rise the card rests: 10 px above the panel's bottom edge (the viewport's), within the panel's x-range.
  await expect.poll(async()=>{const b=(await toast.boundingBox())!;return Math.round(vp.height-(b.y+b.height));}).toBe(10);
  const [t,p]=await Promise.all([toast.boundingBox(),panel.boundingBox()]);
  expect(t!.x).toBeGreaterThanOrEqual(p!.x-0.5);expect(t!.x+t!.width).toBeLessThanOrEqual(p!.x+p!.width+0.5);
  expect(Math.round(p!.y+p!.height)).toBe(vp.height);
 }finally{await context.setOffline(false);}
});
// The race the implementer flagged: W5 is beside the grid (not modal), and its form and the grid's queue each
// send the whole item. What the member sees after a reload must hold both edits.
test('E5 W5 save and a grid write on the same item made while W5 is open: neither is lost',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 const feb=page.locator(`[data-row="item:${f.items.holiday}"][data-month="2"]`);await expect(feb).toHaveText('−800');
 await page.locator('[data-track="plan-item-name"]').filter({hasText:`Ferie ${f.year}`}).click();const panel=page.getByRole('dialog',{name:'Edytuj pozycję'});await expect(panel).toBeVisible();
 await feb.dblclick();await page.getByRole('textbox',{name:'Lut: kwota'}).fill('900');await action(page,()=>page.keyboard.press('Enter'));await expect(feb).toHaveText('−900');
 await panel.getByLabel('NAZWA',{exact:true}).fill('Ferie zimowe');await action(page,()=>panel.getByRole('button',{name:'Zapisz pozycję',exact:true}).click());await expect(panel).toHaveCount(0);
 await page.reload();await expect(page.locator('[data-track="plan-item-name"]').filter({hasText:'Ferie zimowe'})).toHaveCount(1);await expect(feb).toHaveText('−900');
});
test('#265 an Enter that ends an IME composition stays in the grid editor; a plain Enter commits',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 const feb=page.locator(`[data-row="item:${f.items.holiday}"][data-month="2"]`);await feb.dblclick();const editor=page.getByRole('textbox',{name:'Lut: kwota'});await editor.fill('900');
 let posts=0;page.on('request',r=>{if(r.method()==='POST'&&r.headers()['next-action'])posts++;});
 await editor.dispatchEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true});await page.waitForTimeout(300);await expect(editor).toBeVisible();await expect(editor).toHaveValue('900');expect(posts).toBe(0);
 await action(page,()=>editor.press('Enter'));await expect(editor).toHaveCount(0);await expect(feb).toHaveText('−900');
});
test('E5 W5 save while a grid write on the same item is still on its way: neither is lost',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});let actions=0;
 const here=(url:URL)=>url.pathname===`/plan/${f.year}`;
 await page.route(here,async route=>{const r=route.request();if(r.method()==='POST'&&r.headers()['next-action']&&actions++===0)await held;await route.continue();});
 const feb=page.locator(`[data-row="item:${f.items.holiday}"][data-month="2"]`);
 await feb.dblclick();await page.getByRole('textbox',{name:'Lut: kwota'}).fill('900');await page.keyboard.press('Enter');await expect(feb).toHaveText('−900');
 await page.locator('[data-track="plan-item-name"]').filter({hasText:`Ferie ${f.year}`}).click();const panel=page.getByRole('dialog',{name:'Edytuj pozycję'});
 // Next's router sends server actions one after another, so the W5 save waits behind the held grid write:
 // click, then let the grid write go, then wait for both to answer.
 let answered=0;page.on('response',r=>{if(r.request().method()==='POST'&&r.request().headers()['next-action'])answered++;});
 await panel.getByLabel('NAZWA',{exact:true}).fill('Ferie zimowe');await panel.getByRole('button',{name:'Zapisz pozycję',exact:true}).click();
 release();await expect.poll(()=>answered).toBe(2);await expect(panel).toHaveCount(0);await page.unroute(here);
 await page.reload();await expect(page.locator('[data-track="plan-item-name"]').filter({hasText:'Ferie zimowe'})).toHaveCount(1);await expect(feb).toHaveText('−900');
});
// W4 note: „ile miesięcy wpisanych ręcznie nadpisze i które”. When the other member hand-edits one more month
// while W4 is open, the server refuses the stale count; W4 must come back naming the months it now overwrites.
test('E5 W4 reopens with the months the server now counts, and the second confirmation goes through',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');test.setTimeout(60000);
 await sql`update public.budget_lines set mode='average' where id=${f.lines.kids!}`;await sql`update public.budget_line_months set edited=true where line_id=${f.lines.kids!} and month in (3,4,11)`;
 await open(page);await page.getByRole('button',{name:'Ustawienia: Zajęcia dzieci',exact:true}).click();await page.getByRole('radio',{name:'Jak w zeszłym roku',exact:true}).click();
 const w4=page.getByRole('dialog',{name:/Wypełnić/});await expect(w4).toContainText('Nadpisze 3 miesiące wpisane ręcznie: marzec, kwiecień, listopad.');
 await sql`update public.budget_line_months set edited=true where line_id=${f.lines.kids!} and month=5`;
 await action(page,()=>w4.getByRole('button',{name:'Wypełnij i nadpisz 3',exact:true}).click());
 // Round 2: hard assertions (round 1b had them soft so the second confirmation was exercised while W4 was wrong).
 await expect(w4).toContainText('Nadpisze 4 miesiące wpisane ręcznie: marzec, kwiecień, maj, listopad.');
 await expect(w4.locator('[data-track="plan-refill-confirm"]')).toHaveText('Wypełnij i nadpisz 4');await shot(page,'E5-W4-reopened');
 await action(page,()=>w4.locator('[data-track="plan-refill-confirm"]').click());await expect(w4).toHaveCount(0);
 expect((await sql`select count(*)::int as n from public.budget_line_months where line_id=${f.lines.kids!} and edited`)[0]!.n).toBe(0);
});
test('E5 W3 suggestion count, BU023 W3b second click, approved grid; W4 and suggestion frame shots',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');test.setTimeout(90000);
 await sql`update public.budget_lines set mode='average' where id=${f.lines.kids!}`;await sql`update public.budget_line_months set edited=true,refund_edited=true where line_id=${f.lines.kids!} and month in (3,4,11)`;
 await open(page);await shot(page,'E5-suggestion-Zachowaj-Odrzuc');await page.getByRole('button',{name:'Ustawienia: Zajęcia dzieci',exact:true}).click();await page.getByRole('radio',{name:'Jak w zeszłym roku',exact:true}).click();
 await expect(page.getByRole('dialog',{name:/Wypełnić/})).toContainText('Nadpisze 3 miesiące wpisane ręcznie: marzec, kwiecień, listopad.');await shot(page,'E5-W4-xlHtZ');await page.getByRole('dialog',{name:/Wypełnić/}).getByRole('button',{name:'Anuluj',exact:true}).click();await closePanel(page);
 await page.locator('[data-track="plan-approve"]').click();await expect(page.getByRole('dialog')).toContainText('Niezachowane propozycje zostaną usunięte (2): Wakacje Chorwacja, Obóz Zosi.');await shot(page,'E5-W3-mMSFA-suggestions');
 // The other member keeps one while W3 is open. The real action/RPC must refuse stale confirmation.
 await sql`update public.budget_items set suggestion=false where id=${f.items.suggestion!}`;
 await action(page,()=>page.getByRole('button',{name:'Zatwierdź i usuń 2 propozycje',exact:true}).click());await expect(page.getByRole('dialog')).toHaveAccessibleName('Plan się zmienił — sprawdź jeszcze raz');await expect(page.getByRole('dialog')).toContainText('Wakacje Chorwacja została zachowana');await shot(page,'E5-W3b-l2O6A3');
 await action(page,()=>page.getByRole('button',{name:'Zatwierdź i usuń 1 propozycję',exact:true}).click());await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByText('zatwierdzony',{exact:true})).toBeVisible();await expect(page.locator('[data-track="plan-approve"]')).toHaveCount(0);await shot(page,'E5-grid-approved');await page.reload();await expect(page.locator('[data-track="plan-approve"]')).toHaveCount(0);
});
test('E5 W3 without suggestions has no discarded list',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await sql`update public.budget_items set suggestion=false where plan_id=${f.plan}`;await open(page);await page.locator('[data-track="plan-approve"]').click();await expect(page.getByRole('dialog')).not.toContainText('Niezachowane');await expect(page.getByRole('dialog').getByRole('button',{name:'Zatwierdź plan',exact:true})).toBeVisible();await shot(page,'E5-W3-no-suggestions');
});

// ---- Round 2 (Claude verifier, 2026-10-28): /pm-cpo's words for W5 beside the grid, the category screen's place,
// and W4 reopened. Written from those words; the implementation read for names only.
const STALE='Kwoty tej pozycji zmieniły się w siatce. Wczytano zapisane — sprawdź i zapisz jeszcze raz.';
const holidayRow=async(month:number)=>(await sql`select coalesce(sum(amount_minor),0)::int as a from public.budget_item_payments where item_id=${f.items.holiday!} and month=${month}`)[0]!.a as number;
const holidayName=async()=>(await sql`select name from public.budget_items where id=${f.items.holiday!}`)[0]!.name as string;
async function typeGrid(page:Page,month:number,value:string,label:string){const c=page.locator(`[data-row="item:${f.items.holiday}"][data-month="${month}"]`);await c.dblclick();await page.getByRole('textbox',{name:`${label}: kwota`}).fill(value);await action(page,()=>page.keyboard.press('Enter'));await expect(c).toHaveText(`−${value}`);}
test('E5 round 2 W5 takes a month changed only in the grid silently, and keeps the month it changed itself',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 await page.locator('[data-track="plan-item-name"]').filter({hasText:`Ferie ${f.year}`}).click();const panel=page.getByRole('dialog',{name:'Edytuj pozycję'});
 await panel.getByLabel(/^Kwota płatności: Sty/).fill('700');await panel.getByLabel(/^Kwota płatności: Sty/).blur();
 await typeGrid(page,2,'900','Lut');
 // Silently: the field already reads the grid's amount, nothing is said.
 await expect(panel.getByLabel(/^Kwota płatności: Lut/)).toHaveValue(/^900/);await expect(panel.getByRole('alert')).toHaveCount(0);
 await expect(panel.getByLabel(/^Kwota płatności: Sty/)).toHaveValue(/^700/);
 await action(page,()=>panel.getByRole('button',{name:'Zapisz pozycję',exact:true}).click());await expect(panel).toHaveCount(0);
 expect([await holidayRow(1),await holidayRow(2)]).toEqual([70000,90000]);
 await page.reload();await expect(page.locator(`[data-row="item:${f.items.holiday}"][data-month="1"]`)).toHaveText('−700');await expect(page.locator(`[data-row="item:${f.items.holiday}"][data-month="2"]`)).toHaveText('−900');
});
test('E5 round 2 W5 and the grid changed the same month: the save is refused with the copy, that month reloads, the next save goes',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 await page.locator('[data-track="plan-item-name"]').filter({hasText:`Ferie ${f.year}`}).click();const panel=page.getByRole('dialog',{name:'Edytuj pozycję'});
 await panel.getByLabel('NAZWA',{exact:true}).fill('Ferie zimowe');
 await panel.getByLabel(/^Kwota płatności: Lut/).fill('1000');await panel.getByLabel(/^Kwota płatności: Lut/).blur();
 await typeGrid(page,2,'900','Lut');
 let posts=0;page.on('request',r=>{if(r.method()==='POST'&&r.headers()['next-action'])posts++;});
 await panel.getByRole('button',{name:'Zapisz pozycję',exact:true}).click();
 await expect(panel.getByRole('alert')).toHaveText(STALE);await shot(page,'E5-W5-conflict-toast');
 // That month reloads with what is saved; what else was typed stays; nothing was sent.
 await expect(panel.getByLabel(/^Kwota płatności: Lut/)).toHaveValue(/^900/);await expect(panel.getByLabel('NAZWA',{exact:true})).toHaveValue('Ferie zimowe');
 await expect(panel.getByLabel(/^Kwota płatności: Sty/)).toHaveValue(/^800/);
 expect(posts).toBe(0);expect(await holidayName()).toBe(`Ferie ${f.year}`);expect(await holidayRow(2)).toBe(90000);
 await action(page,()=>panel.getByRole('button',{name:'Zapisz pozycję',exact:true}).click());await expect(panel).toHaveCount(0);
 expect(await holidayName()).toBe('Ferie zimowe');expect([await holidayRow(1),await holidayRow(2)]).toEqual([80000,90000]);
});
// Adversarial: the third order. The W5 save is on its way (held), and the member types into the same item's cell
// in the grid, which stays usable beside the busy panel.
test('E5 round 2 a grid write on the item made while the W5 save is on its way: neither is lost',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 let release!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});let actions=0;const here=(url:URL)=>url.pathname===`/plan/${f.year}`;
 await page.route(here,async route=>{const r=route.request();if(r.method()==='POST'&&r.headers()['next-action']&&actions++===0)await held;await route.continue();});
 await page.locator('[data-track="plan-item-name"]').filter({hasText:`Ferie ${f.year}`}).click();const panel=page.getByRole('dialog',{name:'Edytuj pozycję'});
 await panel.getByLabel('NAZWA',{exact:true}).fill('Ferie zimowe');await panel.getByRole('button',{name:'Zapisz pozycję',exact:true}).click();
 const feb=page.locator(`[data-row="item:${f.items.holiday}"][data-month="2"]`);await feb.dblclick();await page.getByRole('textbox',{name:'Lut: kwota'}).fill('900');await page.keyboard.press('Enter');
 release();await expect(panel).toHaveCount(0);await expect.poll(()=>holidayRow(2),{timeout:10000}).toBe(90000);await page.waitForLoadState('networkidle');await page.unroute(here);
 expect(await holidayName()).toBe('Ferie zimowe');
});
// Adversarial: a grid step made before a W5 save, undone after it. Undo takes back the grid's own step; the W5 save stays.
test('E5 round 2 undoing a grid edit after a W5 save of the same item keeps what W5 saved',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 await typeGrid(page,2,'900','Lut');
 await page.locator('[data-track="plan-item-name"]').filter({hasText:`Ferie ${f.year}`}).click();const panel=page.getByRole('dialog',{name:'Edytuj pozycję'});
 await panel.getByLabel('NAZWA',{exact:true}).fill('Ferie zimowe');await panel.getByLabel(/^Kwota płatności: Sty/).fill('700');
 await action(page,()=>panel.getByRole('button',{name:'Zapisz pozycję',exact:true}).click());await expect(panel).toHaveCount(0);
 await page.locator(`[data-row="item:${f.items.holiday}"][data-month="2"]`).click();await action(page,()=>page.keyboard.press('Control+z'));
 await expect(page.locator(`[data-row="item:${f.items.holiday}"][data-month="2"]`)).toHaveText('−800');
 expect.soft(await holidayName(),'W5 rename survives the grid undo').toBe('Ferie zimowe');expect.soft(await holidayRow(1),'W5 January survives the grid undo').toBe(70000);
});
test('E5 round 2 wide: the category screen is in view the moment it opens; the grid stays visible and where it was',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);await page.evaluate(()=>window.scrollTo({top:200,behavior:'instant'}));
 await page.locator('[data-track="plan-new-item"]').first().dispatchEvent('click');const panel=page.getByRole('dialog',{name:'Nowa pozycja'});await expect(panel).toBeVisible();
 const before=await page.evaluate(()=>[window.scrollX,window.scrollY]);expect(before[1]).toBeGreaterThan(0);
 await panel.getByLabel('NAZWA',{exact:true}).fill('Obóz Zosi');await panel.getByRole('button',{name:/^KATEGORIA /}).click();
 const screen=page.locator('[data-category-screen-root]');await expect(screen).toBeVisible();
 // No scrolling of any kind before these checks: the screen and its first choices are where the member looks.
 const box=(await screen.boundingBox())!;expect([Math.round(box.y),Math.round(box.x+box.width),Math.round(box.height)]).toEqual([0,1440,900]);
 await expect(screen.getByRole('searchbox')).toBeInViewport();
 const pick=page.getByRole('button',{name:'Zajęcia dzieci',exact:true});await expect(pick).toBeInViewport();
 expect(await pick.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})).toBe(true);
 await expect(page.locator(`[data-row="line:${f.cats.food}"][data-month="1"]`)).toBeInViewport();
 expect(await page.evaluate(()=>[window.scrollX,window.scrollY])).toEqual(before);await shot(page,'E5-W5-category-sheet-wide-open');
 await pick.click();await expect(screen).toHaveCount(0);await expect(panel.getByRole('button',{name:/^KATEGORIA /})).toContainText('Zajęcia dzieci');await expect(panel.getByLabel('NAZWA',{exact:true})).toHaveValue('Obóz Zosi');
 expect(await page.evaluate(()=>[window.scrollX,window.scrollY])).toEqual(before);
});
// Adversarial (side-panel.tsx's own promise: „Escape closes it, unless a window or sheet opened from it is the one
// Escape is for”): Escape on the category screen closes that screen only; W5 and what was typed stay.
test('E5 round 2 wide: Escape on the category screen opened from W5 closes that screen only',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 await page.locator('[data-track="plan-new-item"]').first().click();const panel=page.getByRole('dialog',{name:'Nowa pozycja'});
 await panel.getByLabel('NAZWA',{exact:true}).fill('Obóz Zosi');await panel.getByRole('button',{name:/^KATEGORIA /}).click();
 const screen=page.locator('[data-category-screen-root]');await expect(screen).toBeVisible();await page.keyboard.press('Escape');
 await expect(screen).toHaveCount(0);await expect(panel).toBeVisible();await expect(panel.getByLabel('NAZWA',{exact:true})).toHaveValue('Obóz Zosi');
});
test('E5 round 2 phone: after a category pick in W5 the grid keeps its sideways and vertical scroll',async({page},info)=>{
 test.skip(info.project.name!=='webkit-iphone');await open(page);await page.evaluate(()=>window.scrollTo({left:400,top:300,behavior:'instant'}));
 const start=await page.evaluate(()=>[window.scrollX,window.scrollY]);expect(start[0]).toBeGreaterThan(100);expect(start[1]).toBeGreaterThan(100);
 await page.locator('[data-track="plan-new-item"]').first().dispatchEvent('click');const panel=page.getByRole('dialog',{name:'Nowa pozycja'});await expect(panel).toBeVisible();
 const opened=await page.evaluate(()=>[window.scrollX,window.scrollY]);
 await panel.getByLabel('NAZWA',{exact:true}).fill('Obóz Zosi');await panel.getByRole('button',{name:/^KATEGORIA /}).click();
 const pick=page.getByRole('button',{name:'Zajęcia dzieci',exact:true});await pick.scrollIntoViewIfNeeded();await pick.click();
 await expect(panel.getByRole('button',{name:/^KATEGORIA /})).toContainText('Zajęcia dzieci');await expect(panel.getByLabel('NAZWA',{exact:true})).toHaveValue('Obóz Zosi');
 expect(await page.evaluate(()=>[window.scrollX,window.scrollY]),'scroll after the pick, as when W5 opened').toEqual(opened);
 await panel.getByRole('button',{name:'Anuluj',exact:true}).click();await expect(panel).toHaveCount(0);
 expect(await page.evaluate(()=>[window.scrollX,window.scrollY]),'the grid where it was before W5').toEqual(start);
});
// W4's count when the other member hand-edits both the amount and the refund of one more month: W4 names the
// month once, and the confirmation it sends is the one the server checks (cells), so it goes through.
test('E5 round 2 W4 reopened after another month got both amount and refund hand-edited names it once and goes through',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');
 await sql`update public.budget_lines set mode='average' where id=${f.lines.kids!}`;await sql`update public.budget_line_months set edited=true where line_id=${f.lines.kids!} and month in (3,4,11)`;
 await open(page);await page.getByRole('button',{name:'Ustawienia: Zajęcia dzieci',exact:true}).click();await page.getByRole('radio',{name:'Jak w zeszłym roku',exact:true}).click();
 const w4=page.getByRole('dialog',{name:/Wypełnić/});await expect(w4).toContainText('Nadpisze 3 miesiące wpisane ręcznie: marzec, kwiecień, listopad.');
 await sql`update public.budget_line_months set edited=true,refund_edited=true where line_id=${f.lines.kids!} and month=5`;
 await action(page,()=>w4.getByRole('button',{name:'Wypełnij i nadpisz 3',exact:true}).click());
 await expect(w4).toContainText('Nadpisze 4 miesiące wpisane ręcznie: marzec, kwiecień, maj, listopad.');
 await action(page,()=>w4.locator('[data-track="plan-refill-confirm"]').click());await expect(w4).toHaveCount(0);
 expect((await sql`select count(*)::int as n from public.budget_line_months where line_id=${f.lines.kids!} and (edited or refund_edited)`)[0]!.n).toBe(0);
 expect((await sql`select mode from public.budget_lines where id=${f.lines.kids!}`)[0]!.mode).toBe('last_year');
});

// Round 5 (owner on the laptop, via /pm-cpo; /cto light tier): on the wide layout the month field opens a dropdown
// anchored to it — keyboard-selectable, closing on a pick, Escape or a press outside, Escape staying inside W5. The
// phone keeps the sheet.
test('E5 round 5 wide: the month field opens a dropdown under it; arrows and Enter pick; Escape and a press outside close it, W5 stays',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning');await open(page);
 await page.locator('[data-track="plan-item-name"]').filter({hasText:'Ferie'}).click();const panel=page.getByRole('dialog',{name:'Edytuj pozycję'});await expect(panel).toBeVisible();
 const field=panel.getByRole('button',{name:'Miesiąc: Styczeń',exact:true});await field.click();
 const list=panel.getByRole('listbox',{name:'Miesiąc płatności'});await expect(list).toBeVisible();
 await expect(page.getByRole('dialog')).toHaveCount(1);
 const [fb,lb]=await Promise.all([field.boundingBox(),list.boundingBox()]);expect(lb!.y).toBeGreaterThanOrEqual(fb!.y+fb!.height-1);expect(Math.abs(lb!.x-fb!.x)).toBeLessThan(2);
 await expect(list.getByRole('option')).toHaveCount(12);await expect(list.getByRole('option',{name:'Styczeń',exact:true})).toBeFocused();
 await shot(page,'E5-W5-month-dropdown-wide-open');
 await page.keyboard.press('ArrowDown');await page.keyboard.press('Enter');await expect(list).toHaveCount(0);
 await expect(panel.getByRole('button',{name:'Miesiąc: Luty',exact:true}).first()).toBeVisible();
 await panel.getByRole('button',{name:'Miesiąc: Luty',exact:true}).first().click();await expect(list).toBeVisible();await page.keyboard.press('Escape');
 await expect(list).toHaveCount(0);await expect(panel).toBeVisible();
 await panel.getByRole('button',{name:'Miesiąc: Luty',exact:true}).first().click();await expect(list).toBeVisible();
 await panel.getByRole('heading',{name:'Edytuj pozycję'}).click();await expect(list).toHaveCount(0);await expect(panel).toBeVisible();
});
test('E5 round 5 phone: the month field keeps the sheet',async({page},info)=>{
 test.skip(info.project.name!=='webkit-iphone');await open(page);
 await page.locator('[data-track="plan-item-name"]').filter({hasText:'Ferie'}).click();const panel=page.getByRole('dialog',{name:'Edytuj pozycję'});await expect(panel).toBeVisible();
 await panel.getByRole('button',{name:'Miesiąc: Styczeń',exact:true}).click();
 await expect(page.getByRole('listbox')).toHaveCount(0);await expect(page.getByRole('button',{name:`Lut ${f.year}`,exact:true})).toBeVisible();
});
