import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
import * as C from '../web/core.js';
import {handleHostWindow} from './fixtures/host-window.mjs';

process.env.LITAKOVA_SERVER_SOURCE=new URL('../Code.gs',import.meta.url).pathname;
const {api,context,instructorToken,credential}=await import('./fixtures/server_model.mjs');
const teacher={token:instructorToken,user:api('GET','/api/workspace',instructorToken).user};
const groupA=api('POST','/api/instructor/groups',instructorToken,{name:'Група UI Альфа'}).group;
const groupB=api('POST','/api/instructor/groups',instructorToken,{name:'Група UI Бета'}).group;
const register=(fullName,username,g)=>api('POST','/api/register','',{
 fullName,username,groupId:g.id,...credential('synthetic-retake-ui-only')
});
const chosen=register('Коваль Андрій Умовний','retake-ui-andrii',groupA);
const namesake=register('Коваль Олена Умовна','retake-ui-olena',groupB);
const noResult=register('Мельник Іван Умовний','retake-ui-no-result',groupA);
const source=api('POST','/api/instructor/tests',instructorToken,{
 title:'Основне синтетичне тренування',mode:'training',published:true,passingPercent:70,description:'[[LK-RANDOM:N]]',
 questions:[{text:'Знайдіть правильний варіант',answers:[{text:'Правильний варіант',isCorrect:true},{text:'Неправильний варіант',isCorrect:false}]}]
}).test;
function originalResult(actor){
 const submissionId='pc-'+crypto.randomUUID();
 const start=api('POST',`/api/tests/${source.id}/start`,actor.token,{submissionId});
 const q=start.test.questions[0];
 const body=C.submission({test:start.test,startPermit:start.startPermit,submissionId,startedUptime:0,answers:{[q.id]:q.answers[1].id}},10000);
 const accepted=api('POST','/api/results',actor.token,body).result;
 return api('GET','/api/my-results',actor.token).results.find(result=>String(result.id)===String(accepted.id));
}
const earlier=originalResult(chosen),earlierNamesake=originalResult(namesake);
assert.equal(earlier.passed,false);

const grantPath=`/api/instructor/tests/${source.id}/individual-retake`;
const calls=[],errors=[],checks=[],profiles=new Map(),journals=new Map();
for(const [key,actor] of Object.entries({teacher,chosen,namesake})){
 profiles.set(key,{version:1,theme:'light',session:actor,groups:[groupA,groupB],accounts:{}});
 journals.set(key,{});
}
let dropGrantAck=false,created=null;
const mediaTypes={'.html':'text/html','.js':'text/javascript','.css':'text/css','.png':'image/png','.ttf':'font/ttf'};
const web=fileURLToPath(new URL('../web/',import.meta.url));
const server=http.createServer(async(req,res)=>{
 if(handleHostWindow(req,res))return;
 try{
  const url=new URL(req.url,'http://fixture'),route=url.pathname,key=req.headers['x-lk-key']||url.searchParams.get('key');
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Content-Type','application/json');
  if(route==='/clock'){res.end(JSON.stringify({ok:true,uptime:100000+performance.now(),launchId:'retake-ui-host'}));return;}
  if(route.startsWith('/updates/')){res.end(JSON.stringify({ok:true,state:2,message:'Установлено актуальну версію.'}));return;}
  if(route==='/state'||route==='/journal'){
   if(!profiles.has(key))throw Error('Unknown synthetic profile');
   const store=route==='/state'?profiles:journals;
   if(req.method==='POST'){
    let raw='';for await(const chunk of req)raw+=chunk;
    store.set(key,JSON.parse(raw));res.end('{"ok":true}');
   }else res.end(JSON.stringify(store.get(key)));
   return;
  }
  if(route==='/rpc'){
   let raw='';for await(const chunk of req)raw+=chunk;
   const request=JSON.parse(raw);
   calls.push({key,method:request.method,path:request.path,body:request.body});
   const response=context.doPost({postData:{contents:raw}}).text;
   if(request.path===grantPath&&request.method==='POST'&&dropGrantAck){
    dropGrantAck=false;created=JSON.parse(response);
    if(created.ok){res.end(JSON.stringify({ok:false,code:'NETWORK',error:'Тестова втрата підтвердження'}));return;}
   }
   res.end(response);return;
  }
  const filename=path.resolve(web,route==='/'?'index.html':decodeURIComponent(route.slice(1)));
  if(!filename.startsWith(web)||!fs.existsSync(filename)||!fs.statSync(filename).isFile()){
   res.writeHead(404);res.end();return;
  }
  res.setHeader('Content-Type',mediaTypes[path.extname(filename)]||'application/octet-stream');
  res.end(fs.readFileSync(filename));
 }catch(error){errors.push(error.message);res.writeHead(500);res.end(JSON.stringify({error:error.message}));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
let browser;
const modal=page=>page.locator('#modal');
const card=(page,id)=>page.locator('.test-card').filter({has:page.locator(`[data-id="${id}"]`)});
const startButton=(page,id)=>page.locator(`[data-action="start"][data-id="${id}"]`);
const grantRequests=()=>calls.filter(c=>c.method==='POST'&&c.path===grantPath);
async function check(name,run){await run();checks.push(name);console.log('PASS '+name);}
async function pc(key){
 const isolated=await browser.newContext({viewport:{width:1360,height:900},locale:'uk-UA'});
 const page=await isolated.newPage();page.setDefaultTimeout(12000);page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin+'/?key='+key);
 await page.locator('.layout').waitFor();
 await page.locator('.topbar').filter({hasText:'Оновлено'}).waitFor();
 await page.locator('.nav [data-page="tests"]').click();
 return page;
}
async function refresh(page){
 const response=page.waitForResponse(r=>r.url().endsWith('/rpc')&&r.request().postDataJSON()?.path==='/api/workspace');
 await page.locator('.topbar [data-action="refresh"]').click();
 await (await response).finished();
 await page.locator('.topbar [data-action="refresh"]:not([disabled])').waitFor();
}

try{
 browser=await chromium.launch({headless:true,args:['--no-sandbox'],executablePath:process.env.LITAKOVA_CHROMIUM_EXECUTABLE});
 const selectedPage=await pc('chosen'),otherPage=await pc('namesake'),teacherPage=await pc('teacher');
 const form=modal(teacherPage),submit=form.locator('button.primary');
 const enroll=form.locator('[data-action="individual-retake"]');
 const search=form.locator('#retake-cadet-search'),chooser=form.locator('[name="retakeUserId"]');
 await card(teacherPage,source.id).locator('[data-action="test-access"]').click();
 await enroll.click();
 await search.waitFor();
 await check('Local surname search distinguishes namesakes by full name, group and login',async()=>{
  const before=calls.filter(c=>c.key==='teacher').length;
  await search.fill('ніхтонезнайдений');
  assert.equal(await chooser.locator(`option[value="${chosen.user.id}"]`).count(),0);
  assert.equal(await submit.isDisabled(),true);
  await search.fill('Ко');await search.fill('Коваль');
  const optionA=chooser.locator(`option[value="${chosen.user.id}"]`),optionB=chooser.locator(`option[value="${namesake.user.id}"]`);
  for(const [option,actor,group] of [[optionA,chosen,groupA],[optionB,namesake,groupB]]){
   const label=await option.textContent();
   assert.ok(label.includes(actor.user.fullName));assert.ok(label.includes(group.name));assert.ok(label.includes(actor.user.username));
  }
  // Allow a delayed search request to appear too. The normal background
  // intervals are much longer and the freshly opened instructor profile is idle.
  await teacherPage.waitForTimeout(350);
  assert.equal(calls.filter(c=>c.key==='teacher').length,before,'Typing must only filter the loaded list');
  await chooser.selectOption(String(chosen.user.id));
  assert.ok((await form.locator('#retake-cadet-selection').textContent()).includes(chosen.user.fullName));
 });

 await check('A rejected assignment allows the instructor to select a new cadet',async()=>{
  await search.fill('Мельник');
  await chooser.selectOption(String(noResult.user.id));
  await submit.click();
  await teacherPage.locator('#toast').filter({hasText:'немає збереженого результату'}).waitFor();
  assert.equal(grantRequests().length,1);
  assert.equal(String(grantRequests()[0].body.userId),String(noResult.user.id));
  await form.locator('#retake-cadet-search:not([disabled])').waitFor();
  assert.equal(await chooser.isEnabled(),true);
  await search.fill('Коваль');
  await chooser.selectOption(String(chosen.user.id));
  assert.ok((await form.locator('#retake-cadet-selection').textContent()).includes(chosen.user.fullName));
 });

 await check('A lost acknowledgement retries the same cadet ID and request without another copy',async()=>{
  const before=grantRequests().length;
  dropGrantAck=true;
  await submit.click();
  await teacherPage.locator('#toast').filter({hasText:'Тестова втрата підтвердження'}).waitFor();
  assert.equal(created.ok,true);assert.equal(created.existing,false);
  const [command]=grantRequests().slice(before).map(c=>c.body);
  assert.equal(grantRequests().length,before+1);
  assert.equal(String(command.userId),String(chosen.user.id));
  const requestId=command.requestId;
  assert.ok(typeof requestId==='string'&&requestId.length>=8);
  assert.notEqual(requestId,grantRequests()[0].body.requestId,'Changing recipients must begin a new command');
  await submit.click();
  await form.waitFor({state:'hidden'});
  await teacherPage.locator('#toast').filter({hasText:'Попередній результат збережено'}).waitFor();
  assert.deepEqual(grantRequests().slice(before).map(c=>c.body),[command,command]);
  const copies=api('GET','/api/tests',chosen.token).tests.filter(t=>t.individualRetake);
  assert.deepEqual(copies.map(t=>String(t.id)),[String(created.test.id)]);
 });

 const copy=created.test;
 await check('The new test is visible and open only in the selected cadet account',async()=>{
  await refresh(selectedPage);await refresh(otherPage);
  const selectedCard=card(selectedPage,copy.id);
  await selectedCard.getByText('Індивідуальне перескладання',{exact:true}).waitFor();
  assert.equal(await startButton(selectedPage,copy.id).isEnabled(),true);
  assert.equal(await startButton(otherPage,copy.id).count(),0);
  assert.equal(await otherPage.locator('.test-card').filter({hasText:copy.title}).count(),0);
  assert.ok(!api('GET','/api/tests',namesake.token).tests.some(t=>String(t.id)===String(copy.id)));
 });

 await check('Normal start and finish add a separate retake result and preserve both originals',async()=>{
  await startButton(selectedPage,copy.id).click();
  await modal(selectedPage).locator('button.primary').click();
  await selectedPage.locator('.runner').waitFor();
  await selectedPage.getByText('Правильний варіант',{exact:true}).click();
  await selectedPage.locator('[data-action="finish"]').click();
  await modal(selectedPage).locator('button.primary').click();
  await selectedPage.locator('.result-card').waitFor();
  const waitForResult=()=>{
   const a=profiles.get('chosen')?.accounts?.[chosen.user.id];
   return a?.results?.some(r=>String(r.testId)===String(copy.id))&&a.pending.length===0;
  };
  for(let attempt=0;attempt<100&&!waitForResult();attempt++)await new Promise(resolve=>setTimeout(resolve,50));
  assert.ok(waitForResult(),'Retake must be acknowledged and removed from the queue');
  const mine=api('GET','/api/my-results',chosen.token).results;
  const theirs=api('GET','/api/my-results',namesake.token).results;
  assert.deepEqual(mine.find(r=>String(r.id)===String(earlier.id)),earlier);
  assert.deepEqual(theirs.find(r=>String(r.id)===String(earlierNamesake.id)),earlierNamesake);
  assert.equal(mine.filter(r=>String(r.testId)===String(source.id)).length,1);
  const results=mine.filter(r=>String(r.testId)===String(copy.id));
  assert.equal(results.length,1);assert.equal(results[0].score,100);assert.equal(results[0].passed,true);
  assert.ok(!theirs.some(r=>String(r.testId)===String(copy.id)));
 });

 assert.deepEqual(errors,[]);
 fs.mkdirSync(new URL('../verification/',import.meta.url),{recursive:true});
 const report={status:'passed',passed:checks.length,checks,productionRequests:0,browser:'actual app with synthetic native transport and Apps Script Sheets model'};
 fs.writeFileSync(new URL('../verification/individual-retake-ui.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report));
}finally{
 await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
}
