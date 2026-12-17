// Shots for /pm-cpo (#216): a zero-plan line with spending in both places, a ⚡ one-off, an over-plan line absent from
// „Nieplanowane”. Runs only with FINHUB_SHOT_DIR set.
import {test,expect,type Page} from '@playwright/test';
import postgres from 'postgres';
import {mkdirSync} from 'node:fs';
import {DB_URL,STATE_PATHS,gotoHydrated,resetHousehold} from './_support';
import {seedBudgetFrame} from './_support/budget';
const sql=postgres(DB_URL,{prepare:false,onnotice:()=>{}});
const OUT=process.env.FINHUB_SHOT_DIR??'';
test.skip(OUT==='','set FINHUB_SHOT_DIR to take the screenshots');
test.use({locale:'pl-PL',timezoneId:'Europe/Warsaw',storageState:STATE_PATHS.member});
test.afterAll(async()=>{await sql.end();});

async function region(page:Page,name:string,file:string){
 const r=page.getByRole('region',{name,exact:true});await r.scrollIntoViewIfNeeded();await page.waitForTimeout(400);
 mkdirSync(OUT,{recursive:true});await r.screenshot({path:`${OUT}/${file}.png`});
}

test('#216 B1: Weterynarz plan 0 in the lines and in Nieplanowane; Media Expert ⚡; Paliwo over plan only in its line',async({page},info)=>{
 test.skip(info.project.name!=='webkit-iphone','phone screen');
 await resetHousehold();const seed=await seedBudgetFrame(sql);
 await gotoHydrated(page,`/miesiac/budzet?miesiac=${seed.current}`);
 await expect(page.getByRole('region',{name:'Nieplanowane',exact:true})).toBeVisible();
 mkdirSync(OUT,{recursive:true});await page.evaluate(async()=>{await document.fonts.ready;});await page.waitForTimeout(800);
 await page.screenshot({path:`${OUT}/216-B1-full.png`,fullPage:true});
 await region(page,'WYDATKI · LINIE','216-lines');
 await region(page,'Nieplanowane','216-nieplanowane');
});
