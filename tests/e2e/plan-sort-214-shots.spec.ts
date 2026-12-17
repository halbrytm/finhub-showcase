// Shots for /pm-cpo (#214 plan item sort, #215 locked rename). Runs only with FINHUB_SHOT_DIR set.
import {test,expect,type Page} from '@playwright/test';
import postgres from 'postgres';
import {mkdirSync} from 'node:fs';
import {DB_URL,STATE_PATHS,gotoHydrated,resetHousehold} from './_support';
import {seedPlanFrame} from './_support/plan';
const sql=postgres(DB_URL,{prepare:false,onnotice:()=>{}});
const OUT=process.env.FINHUB_SHOT_DIR??'';
test.skip(OUT==='','set FINHUB_SHOT_DIR to take the screenshots');
test.use({locale:'pl-PL',timezoneId:'Europe/Warsaw',storageState:STATE_PATHS.member});
test.afterAll(async()=>{await sql.end();});
async function shot(page:Page,name:string,full=false){mkdirSync(OUT,{recursive:true});await page.evaluate(async()=>{await document.fonts.ready;});await page.waitForTimeout(full?1200:300);await page.screenshot({path:`${OUT}/${name}.png`,fullPage:full});}

test('#214 the three orders, items spanning two years and one suggestion',async({page},info)=>{
 test.skip(info.project.name!=='webkit-desktop-planning','the laptop grid');
 await resetHousehold();const f=await seedPlanFrame(sql);
 // More kept items so the orders differ: payments early, late, spread over the year, and one carried from last year's
 // plan (its payments in Y−1, its refund in Y). Invented values.
 await sql.begin(async tx=>{
  await tx`set local session_replication_role=replica`;
  const add=async(plan:string,name:string,cat:string,pays:[number,number][],refunds:[number,number,number][]=[])=>{
   const id=crypto.randomUUID();
   await tx`insert into public.budget_items(id,plan_id,name,kind,category_id,suggestion) values (${id},${plan},${name},'wydatek',${cat},false)`;
   for(const [m,a] of pays) await tx`insert into public.budget_item_payments(item_id,month,amount_minor) values (${id},${m},${a*100})`;
   for(const [m,a,o] of refunds) await tx`insert into public.budget_item_refunds(item_id,month,amount_minor,year_offset) values (${id},${m},${a*100},${o})`;
  };
  await add(f.plan,'Ubezpieczenie auta',f.cats.fuel!,[[3,1200],[9,1200]]);
  await add(f.plan,'Wakacje nad morzem',f.cats.kids!,[[7,5000]]);
  await add(f.plan,'Opłata za szkołę',f.cats.kids!,[[1,800],[11,800]]);
  await add(f.plan,'Przegląd auta',f.cats.fuel!,[[5,600]]);
  await add(f.previous,'Rehabilitacja',f.cats.health!,[[10,1500]],[[2,1200,1]]);
 });
 await gotoHydrated(page,`/plan/${f.year}`);await expect(page.getByRole('grid')).toBeVisible();
 const items=page.getByText('WYDATKI · POZYCJE',{exact:true});await items.scrollIntoViewIfNeeded();
 await shot(page,'214-suma',true);
 const control=page.getByRole('button',{name:/^Sortuj:/}).first();
 await control.click();await shot(page,'214-dropdown-open');
 await page.getByRole('option',{name:'pierwsza płatność'}).click();await shot(page,'214-pierwsza-platnosc',true);
 await control.click();await page.getByRole('option',{name:'ostatnia płatność'}).click();await shot(page,'214-ostatnia-platnosc',true);
});

test('#215 „Przelew własny” rename sheet locked',async({page},info)=>{
 test.skip(info.project.name!=='webkit-iphone','phone screen');
 await resetHousehold();
 await sql`insert into public.categories(name,is_own_transfer,color_group) values ('Przelew własny',true,'neutral') on conflict(name) do update set is_own_transfer=true, active=true`;
 await gotoHydrated(page,'/wiecej/kategorie');
 const row=page.locator('li').filter({hasText:'Przelew własny'}).first();await row.scrollIntoViewIfNeeded();
 await page.getByRole('button',{name:'Opcje: Przelew własny'}).click();
 await page.getByTestId('kategoria-rename').click();
 await expect(page.getByTestId('rename-locked')).toBeVisible();await shot(page,'215-rename-locked');
});
