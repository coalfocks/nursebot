// Synthetic browser QA; one context at a time, no data writes or credentials printed.
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require=createRequire('/home/skribert/skriber-fe/package.json');
const {chromium}=require('playwright-core');
const cfg=JSON.parse(fs.readFileSync(process.env.HOME+'/p95emr-backend/accounts.json'));
const app='http://127.0.0.1:55864/p95emr';
const cases=[[53,'201'],[50,'L&D 04 A'],[51,'L&D 04 B'],[52,'L&D 04 C'],[59,'L&D 05 A'],[60,'L&D 05 B'],[61,'L&D 05 C']];
const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
let checks=0;
try {
 for(const key of ['admin.a','admin.b']){
  const ctx=await browser.newContext();
  try{
   const page=await ctx.newPage();const writes=[];const authorReads=[];
   page.on('request',r=>{const url=new URL(r.url());if(!['GET','HEAD','OPTIONS'].includes(r.method())&&/\/rest\/v1\/(?!rpc\/)/.test(url.pathname))writes.push(url.pathname);if(/rpc\/(get_manual_mar_packet|get_mar_assignment_reader)/.test(url.pathname))authorReads.push(url.pathname);});
   const user=cfg.users.find(u=>u.email===`p95emr.${key}@example.test`);
   await page.goto(app+'/login');await page.fill('input[type=email]',user.email);await page.fill('input[type=password]',user.password);await page.click('button[type=submit]');await page.waitForURL(u=>!u.pathname.includes('/login'));
   for(const [room,label] of cases){
    await page.goto(`${app}/emr?roomId=${room}&tab=mar`);
    await page.getByRole('tab',{name:'MAR',exact:true}).click();
    const teaching=page.getByRole('region',{name:'Teaching MAR'});
    await teaching.getByText(`Synthetic teaching marker ${label}`,{exact:true}).waitFor();
    if(await teaching.locator('tbody tr').count()!==1)throw Error('Wrong stage marker count');
    if(await teaching.getByRole('button').count())throw Error('Unexpected teaching control');
    if(room===60)await teaching.getByText(/Unpublished saved history/).waitFor();
    await teaching.getByText(`${room===59?2:room===60?3:1} h prior`,{exact:true}).waitFor();
    checks++;
   }
   let fail=true;
   await page.route('**/rest/v1/rpc/get_school_teaching_mar',async route=>{if(fail){fail=false;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'Synthetic unavailable'})});}else await route.continue();});
   await page.goto(`${app}/emr?roomId=53&tab=mar`);await page.getByRole('tab',{name:'MAR',exact:true}).click();
   await page.getByRole('button',{name:'Retry teaching MAR'}).waitFor();await page.getByRole('button',{name:'Retry teaching MAR'}).click();await page.getByText('Synthetic teaching marker 201',{exact:true}).waitFor();checks++;
   await page.unroute('**/rest/v1/rpc/get_school_teaching_mar');
   let invalid=true;
   await page.route('**/rest/v1/rpc/get_school_teaching_mar',async route=>{if(invalid){invalid=false;await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({status:'unavailable',source:'published',events:[]})});}else await route.continue();});
   await page.goto(`${app}/emr?roomId=53&tab=mar`);await page.getByRole('tab',{name:'MAR',exact:true}).click();
   await page.getByRole('button',{name:'Retry teaching MAR'}).waitFor();
   if(await page.getByText('Confirmed empty teaching history.',{exact:true}).count())throw Error('Invalid history called empty');
   await page.getByRole('button',{name:'Retry teaching MAR'}).click();await page.getByText('Synthetic teaching marker 201',{exact:true}).waitFor();checks++;
   if(writes.length||authorReads.length)throw Error('Teaching view used writes or existing author/assignment reader');
   console.log('PASS',key,'7 exact stages, unpublished label, failed read/retry, no writes or author/assignment reader');
  }finally{await ctx.close();}
 }
 console.log('Teaching MAR browser:',checks,'checks passed');
} finally {await browser.close();}
