// Synthetic p95stage only. No messages, resets, creates, order edits or credentials printed.
import fs from 'node:fs';
import {createRequire} from 'node:module';
const require=createRequire('/home/skribert/skriber-fe/package.json');const{chromium}=require('playwright-core');
const cfg=JSON.parse(fs.readFileSync(process.env.HOME+'/p95stage-backend/accounts.json'));
const APP='http://127.0.0.1:55904/p95stage';const aid=n=>`95a50000-0000-4000-8000-${String(n).padStart(12,'0')}`;
let count=0;
const browser=await chromium.launch({executablePath:'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
const ok=(condition,label)=>{if(!condition)throw Error(label);count++;console.log('PASS',label);};
try{
 for(const sandbox of [false,true]){
  const ctx=await browser.newContext();try{
   const page=await ctx.newPage();const reads=[];const assignmentWrites=[];const dataWrites=[];
   page.on('request',r=>{if(/\/rest\/v1\/(?!rpc\/)/.test(r.url())&&!['GET','HEAD','OPTIONS'].includes(r.method()))dataWrites.push(r.method());if(/\/monitor\/assignments\//.test(r.url()))reads.push(r.url());if(/\/rest\/v1\/student_room_assignments(?:\?|$)/.test(r.url())&&!['GET','HEAD','OPTIONS'].includes(r.method()))assignmentWrites.push(r.method());});
   const user=cfg.users.find(u=>u.id===(sandbox?'16160000-0000-4000-8000-0000000000f1':'b9100000-0000-4000-8000-000000000006'));
   await page.goto(APP+'/login');await page.fill('input[type=email]',user.email);await page.fill('input[type=password]',user.password);await page.click('button[type=submit]');await page.waitForURL(u=>!u.pathname.includes('/login'));
   await page.goto(APP+'/emr');await page.getByPlaceholder('Search patients...').fill('L&D 05');
   await page.locator('[data-testid="emr-patient-item"][data-room-id="60"]').waitFor();
   const cards=page.locator('[data-testid="emr-patient-item"]');
   ok(await cards.count()===(sandbox?3:2),`${sandbox?'sandbox':'student'} released stages separate; future hidden`);
   const fresh=sandbox?7:3,stageA=sandbox?5:1,old=sandbox?6:2;
   const stageCard=room=>page.locator(`[data-testid="emr-patient-item"][data-room-id="${room}"]`);
   ok(await stageCard(60).getAttribute('data-assignment-id')===aid(fresh),'latest B attempt, not completed older retry');
   await stageCard(60).click();await page.waitForURL(u=>u.searchParams.get('assignmentId')===aid(fresh));
   await page.getByTestId('emr-patient-header').filter({hasText:'L&D 05 B'}).waitFor();
   await page.getByRole('tab',{name:/Monitoring/}).waitFor();
   ok(reads.some(url=>url.includes(aid(fresh))), 'monitor meta targets exact B attempt');
   await page.getByRole('tab',{name:'Orders',exact:true}).click();
   await page.getByText(`Synthetic stage L&D 05 B attempt ${fresh}`,{exact:true}).first().waitFor();
   ok(await page.getByText(`Synthetic stage L&D 05 B attempt ${old}`,{exact:true}).count()===0,'Orders excludes completed sibling retry');
   await page.getByRole('tab',{name:'MAR',exact:true}).click();await page.getByText(`Synthetic MAR attempt ${fresh}`,{exact:true}).first().waitFor();
   ok(await page.getByText(`Synthetic MAR attempt ${old}`,{exact:true}).count()===0,'MAR pinned to exact current attempt');
   await page.getByRole('tab',{name:/Vitals/}).click();await page.getByText(String(100+fresh),{exact:true}).first().waitFor();count++;
   await page.reload();await page.getByTestId('emr-patient-header').filter({hasText:'L&D 05 B'}).waitFor();
   ok(new URL(page.url()).searchParams.get('assignmentId')===aid(fresh),'refresh preserves B attempt');
   await page.getByPlaceholder('Search patients...').fill('L&D 05');await stageCard(59).click();await page.waitForURL(u=>u.searchParams.get('assignmentId')===aid(stageA));
   await page.goBack();await page.waitForURL(u=>u.searchParams.get('assignmentId')===aid(fresh));await page.getByTestId('emr-patient-header').filter({hasText:'L&D 05 B'}).waitFor();count++;
   await page.goForward();await page.waitForURL(u=>u.searchParams.get('assignmentId')===aid(stageA));await page.getByTestId('emr-patient-header').filter({hasText:'L&D 05 A'}).waitFor();count++;
   if(sandbox){
    await page.getByPlaceholder('Search patients...').fill('L&D 05');await stageCard(61).click();await page.waitForURL(u=>u.searchParams.get('assignmentId')===aid(8));
    await page.getByTestId('emr-patient-header').filter({hasText:'L&D 05 C'}).waitFor();
    await page.getByRole('tab',{name:/Monitoring/}).waitFor();ok(reads.some(url=>url.includes(aid(8))),'C monitor targets own exact attempt');
    await page.getByRole('tab',{name:'Orders',exact:true}).click();await page.getByText('Synthetic stage L&D 05 C attempt 8',{exact:true}).first().waitFor();count++;
    await page.getByRole('tab',{name:'MAR',exact:true}).click();await page.getByText('Synthetic MAR attempt 8',{exact:true}).first().waitFor();count++;
    await page.getByRole('tab',{name:/Vitals/}).click();await page.getByText('108',{exact:true}).first().waitFor();count++;
   }
   await page.goto(`${APP}/emr?roomId=60&assignmentId=${aid(old)}&tab=orders`);
   await page.getByText(`Synthetic stage L&D 05 B attempt ${old}`,{exact:true}).first().waitFor();
   ok(await page.getByRole('button',{name:'New Order',exact:true}).count()===0 || await page.getByRole('button',{name:'New Order',exact:true}).isDisabled(),'completed retry remains read-only and readable');
   await page.getByRole('tab',{name:'MAR',exact:true}).click();await page.getByText(`Synthetic MAR attempt ${old}`,{exact:true}).first().waitFor();count++;
   await page.getByRole('tab',{name:/Vitals/}).click();await page.getByText(String(100+old),{exact:true}).first().waitFor();count++;
   await page.getByRole('tab',{name:/Monitoring/}).click();count++;
   if(!sandbox){
    await page.goto(`${APP}/emr?roomId=61&assignmentId=${aid(4)}`);await page.getByTestId('emr-open-message').waitFor();
    ok(await page.getByTestId('emr-patient-header').count()===0&&!reads.some(url=>url.includes(aid(4))),'future deep link does not fetch monitor or open chart');
    await page.goto(`${APP}/emr?roomId=60&assignmentId=${aid(7)}`);await page.getByTestId('emr-open-message').waitFor();
    ok(await page.getByTestId('emr-patient-header').count()===0,'another user attempt denied');
   }
   if(sandbox){
    await page.goto(APP+'/test-rooms');
    const heading=page.getByRole('heading',{name:'Room L&D 05 B',exact:true});await heading.waitFor();
    const card=heading.locator('xpath=ancestor::div[contains(@class,"shadow-sm")][1]');
    await card.getByRole('button',{name:'Continue session',exact:true}).click();await page.waitForURL(u=>u.pathname.endsWith('/assignment/'+aid(7)));
    await page.getByRole('button',{name:'Open EMR',exact:true}).click();await page.waitForURL(u=>u.searchParams.get('assignmentId')===aid(7));
    await page.getByTestId('emr-patient-header').filter({hasText:'L&D 05 B'}).waitFor();await page.getByRole('tab',{name:/Monitoring/}).waitFor();count++;
   }
   ok(assignmentWrites.length===0,'browsing creates/updates no assignment');
   ok(dataWrites.length===0,'browse and Continue/Open EMR make no table writes');
  }finally{await ctx.close();}
 }
 console.log('Stage browser checks:',count,'passed');
}finally{await browser.close();}
