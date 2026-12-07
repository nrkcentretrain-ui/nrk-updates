import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {chromium} from 'playwright';
import {handleHostWindow} from './fixtures/host-window.mjs';
process.env.LITAKOVA_SERVER_SOURCE=new URL('../Code.gs',import.meta.url).pathname;
const {api,context,instructorToken,credential}=await import('./fixtures/server_model.mjs');
let serverTime=Date.now(),clockOffset=0,badAck='',blockSave=false,badFinish=false,finishReplyGate=null,pauseAtHandoff=false;
context.Date=class extends Date{constructor(...args){super(...(args.length?args:[serverTime]));}static now(){return serverTime;}};
const group=api('POST','/api/instructor/groups',instructorToken,{name:'Перевірка паузи — навчальна група'}).group;
const cadet=api('POST','/api/register','',{username:'pause-browser-cadet',fullName:'Умовний Курсант Перевірочний',groupId:group.id,...credential('Synthetic-browser-password')});
const teacher={token:instructorToken,user:context.publicUser_(context.requireSession_(instructorToken))};
const test=api('POST','/api/instructor/tests',instructorToken,{title:'Перевірка паузи іспиту',mode:'exam',durationMinutes:60,published:true,description:'[[LK-RANDOM:N]]',questions:[{text:'Оберіть відповідь',answers:[{text:'Правильний варіант',isCorrect:true},{text:'Інший варіант',isCorrect:false}]},{type:'written',text:'Напишіть пояснення',maxPoints:2,answers:[]}]}).test;
const late=api('POST','/api/instructor/tests',instructorToken,{title:'Запізніле підтвердження',mode:'exam',durationMinutes:1,published:true,questions:[{type:'written',text:'Остання локальна відповідь',maxPoints:1,answers:[]}]}).test;
const ack=api('POST','/api/instructor/tests',instructorToken,{title:'Перевірка фінального підтвердження',mode:'exam',durationMinutes:60,published:true,questions:[{type:'written',text:'Безпечний повтор',maxPoints:1,answers:[]}]}).test;
const handoff=api('POST','/api/instructor/tests',instructorToken,{title:'Перевірка передачі під час паузи',mode:'exam',durationMinutes:60,published:true,questions:[{type:'written',text:'Відповідь перед передачею',maxPoints:1,answers:[]}]}).test;
const keys={teacher:'pause-ui-teacher',cadet:'pause-ui-cadet'};
const states=new Map(Object.entries(keys).map(([role,key])=>[key,{version:1,theme:'light',session:role==='teacher'?teacher:cadet,accounts:{},groups:[group]}]));
const journals=new Map(),calls=[],checks=[],errors=[];
const web=new URL('../web/',import.meta.url),output=new URL('../verification/',import.meta.url);
const saved=role=>states.get(keys[role]).accounts[(role==='teacher'?teacher:cadet).user.id];
const server=http.createServer(async(req,res)=>{
 try{
  if(handleHostWindow(req,res))return;
  const url=new URL(req.url,'http://local'),route=url.pathname,key=req.headers['x-lk-key']||url.searchParams.get('key');res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json');
  if(route==='/clock'){res.end(JSON.stringify({ok:true,uptime:100000+performance.now()+clockOffset,launchId:'pause-browser-host'}));return;}
  if(route.startsWith('/updates/')){res.end(JSON.stringify({ok:true,state:2,message:'Актуальна версія'}));return;}
  if(route==='/state'||route==='/journal'){
   if(!states.has(key))throw Error('Unknown synthetic host key');
   const store=route==='/state'?states:journals;
   if(req.method==='POST'){let raw='';for await(const chunk of req)raw+=chunk;store.set(key,JSON.parse(raw));res.end('{"ok":true}');}
   else res.end(JSON.stringify(store.get(key)||{}));return;
  }
  if(route==='/rpc'){
   let raw='';for await(const chunk of req)raw+=chunk;const request=JSON.parse(raw);calls.push(request);
   if(blockSave&&request.path==='/api/exam-session/save'){res.end(JSON.stringify({ok:false,code:'BUSY',error:'Synthetic checkpoint queue'}));return;}
   if(pauseAtHandoff&&request.path==='/api/exam-session/release'){
    pauseAtHandoff=false;
    api('POST','/api/instructor/exam-pauses',instructorToken,{action:'pause',groupId:group.id,expectedRevision:groupState().revision,requestId:crypto.randomUUID()});
   }
   let reply=JSON.parse(context.doPost({postData:{contents:raw}}).text);
   if(badFinish&&request.path==='/api/exam-session/finish'&&reply.completion){badFinish=false;delete reply.completion.result;}
   else if(finishReplyGate&&request.path==='/api/exam-session/finish'&&reply.completion)await finishReplyGate;
   if(request.path==='/api/instructor/exam-pauses'&&request.method==='POST'&&request.body.action===badAck){badAck='';reply={...reply,requestId:'unconfirmed-reply'};}
   res.end(JSON.stringify(reply));return;
  }
  const name=route==='/'?'index.html':route.slice(1);if(name.includes('..')){res.writeHead(404);res.end();return;}
  const file=new URL(name,web);if(!fs.existsSync(file)){res.writeHead(404);res.end();return;}
  res.setHeader('Content-Type',({'.js':'text/javascript','.css':'text/css','.html':'text/html','.png':'image/png','.ttf':'font/ttf'})[path.extname(name)]||'application/octet-stream');res.end(fs.readFileSync(file));
 }catch(x){errors.push(x.message);res.writeHead(500);res.end(JSON.stringify({error:x.message}));}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
const check=async(name,work)=>{await work();checks.push(name);console.log('PASS '+name);};
async function until(test){for(let i=0;i<200;i++){if(test())return;await new Promise(resolve=>setTimeout(resolve,50));}throw Error('Synthetic state did not settle');}
const groupState=()=>api('GET','/api/instructor/exam-pauses',instructorToken,{groupId:group.id});
let browser,teacherPage,cadetPage;
async function resizeCadet(size){
 await cadetPage.waitForFunction(()=>!document.fullscreenElement);
 const connection=await cadetPage.context().newCDPSession(cadetPage);
 const {windowId,bounds}=await connection.send('Browser.getWindowForTarget');
 if(bounds.windowState!=='normal')await connection.send('Browser.setWindowBounds',{windowId,bounds:{windowState:'normal'}});
 await connection.detach();await cadetPage.setViewportSize(size);
}
try{
 browser=await chromium.launch({headless:true,args:['--no-sandbox'],executablePath:process.env.LITAKOVA_CHROMIUM_EXECUTABLE});
 const tc=await browser.newContext({locale:'uk-UA',viewport:{width:1366,height:768}}),cc=await browser.newContext({locale:'uk-UA',viewport:{width:1366,height:768}});
 teacherPage=await tc.newPage();cadetPage=await cc.newPage();
 for(const p of [teacherPage,cadetPage]){p.setDefaultTimeout(12000);p.on('pageerror',x=>errors.push(x.message));}
 await teacherPage.goto(base+'/?key='+keys.teacher);await teacherPage.locator('.layout').waitFor();
 await cadetPage.goto(base+'/?key='+keys.cadet);await cadetPage.locator('.layout').waitFor();
 await check('Instructor finds group pause controls while cadets have no instructor pause action',async()=>{
  await teacherPage.locator('.nav [data-page=groups]').click();await teacherPage.locator('[data-action=exam-pause][data-id="'+group.id+'"]').waitFor();
  assert.equal(await cadetPage.locator('[data-action=exam-pause]').count(),0);
  await teacherPage.locator('[data-action=exam-pause][data-id="'+group.id+'"]').click();await teacherPage.locator('#modal[open]').waitFor();assert.match(await teacherPage.locator('#modal').innerText(),/всі розпочаті іспити/);await teacherPage.locator('[data-action=cancel-modal]').click();
 });
 await cadetPage.locator('.nav [data-page=tests]').click();await cadetPage.locator('[data-action=start][data-id="'+test.id+'"]').click();await cadetPage.locator('#modal button.primary').click();await cadetPage.locator('.runner').waitFor();
 await cadetPage.locator('[data-run-answer]').first().check();await cadetPage.locator('[data-action=next]').click();await cadetPage.locator('[data-run-written]').fill('Відповідь до повітряної тривоги\nДругий рядок');
 await until(()=>saved('cadet')?.run?.answers[test.questions[1].id]?.includes('Другий рядок'));
 serverTime+=25*60000;clockOffset+=25*60000;
 await cadetPage.locator('[data-action=sync-exam]:not([disabled])').click();
 await check('An unverifiable pause acknowledgement keeps one durable command; retry does not pause twice',async()=>{
  await teacherPage.locator('[data-action=exam-pause][data-id="'+group.id+'"]').click();badAck='pause';await teacherPage.locator('#modal button.primary').click();
  await teacherPage.locator('#modal button.primary:not([disabled])').waitFor();assert.ok(groupState().pausedAt);const pending=saved('teacher').examPauseRequests[group.id];assert.ok(pending?.requestId);
  await teacherPage.locator('#modal button.primary').click();await teacherPage.locator('#modal').waitFor({state:'hidden'});
  const sent=calls.filter(c=>c.path==='/api/instructor/exam-pauses'&&c.method==='POST'&&c.body.action==='pause');assert.equal(sent.length,2);assert.equal(sent[0].body.requestId,sent[1].body.requestId);assert.equal(groupState().revision,1);
 });
 await check('Cadet freezes the question, answers and finish controls after receiving the pause',async()=>{
  await cadetPage.locator('[data-action=sync-exam]:not([disabled])').click();await cadetPage.locator('.exam-pause-panel').waitFor();
  await cadetPage.waitForFunction(()=>!document.fullscreenElement);
  assert.equal(await cadetPage.locator('.run-question').isVisible(),false);assert.equal(await cadetPage.locator('.run-answers').evaluate(el=>el.disabled),true);assert.equal(await cadetPage.locator('[data-run-written]').isDisabled(),true);assert.equal(await cadetPage.locator('[data-action=finish]').isDisabled(),true);
  await until(()=>saved('cadet').run.frozenPauseId===saved('cadet').run.pauseId);
  const d=api('GET','/api/exam-session',cadet.token,{examPauseProtocol:1});assert.equal(d.document.value.answers[test.questions[1].id],'Відповідь до повітряної тривоги\nДругий рядок');
  await cadetPage.screenshot({path:new URL('exam-paused-desktop.png',output).pathname});
 });
 await check('Paused view fits a narrow window and the timer does not count an hour-long interruption',async()=>{
  await cadetPage.waitForFunction(()=>document.querySelector('#timer-label')?.textContent==='Іспит призупинено');const timer=await cadetPage.locator('#timer').innerText();
  serverTime+=60*60000;clockOffset+=60*60000;await cadetPage.locator('[data-action=sync-exam]:not([disabled])').click();
  await cadetPage.waitForTimeout(1100);assert.equal(await cadetPage.locator('#timer').innerText(),timer);
  await resizeCadet({width:390,height:844});assert.ok(await cadetPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await cadetPage.screenshot({path:new URL('exam-paused-narrow.png',output).pathname});await resizeCadet({width:1366,height:768});
 });
 await check('Reload and Continue retain the pause and the saved text',async()=>{
  await cadetPage.reload();await cadetPage.locator('.layout').waitFor();await cadetPage.locator('[data-action=resume]').first().click();await cadetPage.locator('.exam-pause-panel').waitFor();
  await cadetPage.waitForFunction(()=>!document.fullscreenElement);
  assert.equal(await cadetPage.locator('.run-answers').evaluate(el=>el.disabled),true);assert.equal(saved('cadet').run.answers[test.questions[1].id],'Відповідь до повітряної тривоги\nДругий рядок');
 });
 await check('A teacher restart confirms a previous resume command and cannot inadvertently pause again',async()=>{
  await teacherPage.locator('[data-action=exam-pause][data-id="'+group.id+'"]').click();await teacherPage.locator('#modal button.primary').filter({hasText:'Продовжити іспити'}).waitFor();badAck='resume';await teacherPage.locator('#modal button.primary').click();await teacherPage.locator('#modal button.primary:not([disabled])').waitFor();
  assert.equal(groupState().pausedAt,0);assert.ok(saved('teacher').examPauseRequests[group.id]);
  await teacherPage.reload();await teacherPage.locator('.layout').waitFor();await teacherPage.locator('.nav [data-page=groups]').click();await teacherPage.locator('[data-action=exam-pause][data-id="'+group.id+'"]').click();await teacherPage.locator('#modal button.primary').filter({hasText:'Призупинити через тривогу'}).waitFor();
  assert.equal(groupState().revision,2);assert.equal(groupState().pausedAt,0);assert.equal(saved('teacher').examPauseRequests[group.id],undefined);await teacherPage.locator('[data-action=cancel-modal]').click();
 });
 await check('Resume restores editing and completion records active time only',async()=>{
  await cadetPage.locator('[data-action=sync-exam]:not([disabled])').click();await cadetPage.locator('.exam-pause-panel').waitFor({state:'hidden'});await cadetPage.locator('.run-question').waitFor();
  assert.equal(await cadetPage.locator('[data-run-written]').inputValue(),'Відповідь до повітряної тривоги\nДругий рядок');assert.equal(await cadetPage.locator('.run-answers').evaluate(el=>el.disabled),false);
  await cadetPage.locator('[data-run-written]').fill('Завершена відповідь після тривоги');await cadetPage.locator('[data-action=finish]').click();await cadetPage.locator('#modal button.primary').click();await cadetPage.locator('.result-card').waitFor();
  const result=api('GET','/api/my-results',cadet.token).results.find(r=>r.testId===test.id);assert.ok(result);assert.equal(result.durationSeconds,25*60);assert.equal(groupState().pausedAt,0);
 });
 await check('An unverified final result stays frozen and automatically retries the identical finish without losing answers',async()=>{
  await cadetPage.locator('.result-card [data-page=tests]').click();await cadetPage.locator('[data-action=start][data-id="'+ack.id+'"]').click();await cadetPage.locator('#modal button.primary').click();await cadetPage.locator('.runner').waitFor();
  await cadetPage.locator('[data-run-written]').fill('Остаточний текст перед некоректним ACK');badFinish=true;let release;finishReplyGate=new Promise(resolve=>release=resolve);
  await cadetPage.locator('[data-action=finish]').click();await cadetPage.locator('#modal button.primary').click();
  await until(()=>saved('cadet')?.run?.finishRequested&&saved('cadet')?.examRequest?.action==='finish'&&calls.filter(c=>c.path==='/api/exam-session/finish'&&c.body.testId===String(ack.id)).length===2);
  assert.equal(await cadetPage.locator('[data-run-written]').isDisabled(),true);
  const pending=saved('cadet').examRequest;release();finishReplyGate=null;await cadetPage.locator('.result-card').waitFor();
  const sends=calls.filter(c=>c.path==='/api/exam-session/finish'&&c.body.submissionId===pending.submissionId);assert.equal(sends.length,2);assert.equal(sends[0].body.requestId,sends[1].body.requestId);
  assert.equal(api('GET','/api/my-results',cadet.token).results.filter(r=>r.testId===ack.id).length,1);assert.equal(saved('cadet').run,null);
 });
 await check('Late local answers remain downloadable after the authoritative deadline result and a reload',async()=>{
  await cadetPage.locator('.result-card [data-page=tests]').click();await cadetPage.locator('[data-action=start][data-id="'+late.id+'"]').click();await cadetPage.locator('#modal button.primary').click();await cadetPage.locator('.runner').waitFor();blockSave=true;
  await cadetPage.locator('[data-run-written]').fill('Остання відповідь, яку сервер не встиг прийняти');await until(()=>saved('cadet')?.run?.answers[late.questions[0].id]?.includes('не встиг'));
  serverTime+=61000;await cadetPage.locator('[data-action=finish]').click();await cadetPage.locator('#modal button.primary').click();await cadetPage.locator('.result-card').waitFor();blockSave=false;
  const result=api('GET','/api/my-results',cadet.token).results.find(r=>r.testId===late.id);assert.ok(result);await cadetPage.locator('.result-card .notice').filter({hasText:'не збігаються'}).waitFor();
  const waiting=cadetPage.waitForEvent('download');await cadetPage.locator('[data-action=export-exam-backup]').click();const download=await waiting;const file=new URL('exam-local-answers.json',output);await download.saveAs(file.pathname);
  const raw=fs.readFileSync(file,'utf8'),copy=JSON.parse(raw);assert.equal(copy.answers[late.questions[0].id],'Остання відповідь, яку сервер не встиг прийняти');assert.equal(copy.resultId,String(result.id));assert.equal(copy.questions[0].text,'Остання локальна відповідь');assert.ok(!raw.includes(cadet.token));assert.ok(!raw.includes(keys.cadet));
  await cadetPage.reload();await cadetPage.locator('.layout').waitFor();await cadetPage.locator('.nav [data-page=results]').click();await cadetPage.locator('[data-action=review-result][data-id="'+result.id+'"]').click();await cadetPage.locator('[data-action=export-exam-backup]').waitFor();
  assert.equal(saved('cadet').examBackups.filter(b=>b.resultId===String(result.id)).length,1);
 });
 await check('A pause during handoff preserves the runner and never reports a successful transfer',async()=>{
  await cadetPage.reload();await cadetPage.locator('.layout').waitFor();
  await cadetPage.locator('.nav [data-page=tests]').click();
  await cadetPage.locator('[data-action=start][data-id="'+handoff.id+'"]').click();
  await cadetPage.locator('#modal button.primary').click();await cadetPage.locator('.runner').waitFor();
  const answer='Відповідь збережено на першому ПК';
  await cadetPage.locator('[data-run-written]').fill(answer);
  const before=api('GET','/api/exam-session',cadet.token,{examPauseProtocol:1}).document.value;
  serverTime+=1000;clockOffset+=1000;pauseAtHandoff=true;
  await cadetPage.locator('[data-action=handoff-exam]').click();
  await cadetPage.locator('#toast').filter({hasText:'Передати його можна після відновлення'}).waitFor();
  await cadetPage.locator('.exam-pause-panel').waitFor();
  const paused=api('GET','/api/exam-session',cadet.token,{examPauseProtocol:1}).document.value;
  assert.equal(paused.ownerId,before.ownerId);assert.equal(paused.fence,before.fence);
  assert.equal(paused.answers[handoff.questions[0].id],answer);assert.equal(paused.frozenPauseId,paused.pauseId);
  assert.equal(await cadetPage.locator('[data-run-written]').isDisabled(),true);
 });
 assert.deepEqual(errors,[]);
 const report={status:'passed',passed:checks.length,checks,errors,productionRequests:0,backend:'actual Code.gs on isolated synthetic Sheets',clients:'actual app.js in independent instructor and cadet browsers'};
 fs.writeFileSync(new URL('exam-pause-ui.json',output),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
