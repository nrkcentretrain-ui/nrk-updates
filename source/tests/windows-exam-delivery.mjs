import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import {api,context as server,instructorToken,credential} from './fixtures/server_model.mjs';

assert.equal(process.platform,'win32','This audit needs the native Windows host');
const exe=path.resolve(process.argv[2]);
const report=path.resolve(process.argv[3]);
const group=api('POST','/api/instructor/groups',instructorToken,{name:'Синтетична група Windows'}).group;
const username='windows-exam-cadet',password='Synthetic-Windows-audit-only';
const cadet=api('POST','/api/register','',{username,fullName:'Синтетичний Курсант',groupId:group.id,...credential(password)});
const test=api('POST','/api/instructor/tests',instructorToken,{
 title:'Синтетичний іспит Windows',mode:'exam',durationMinutes:20,published:true,description:'[[LK-RANDOM:N]]',
 questions:Array.from({length:50},(_,i)=>({text:'Синтетичне питання '+(i+1),
  answers:[{text:'Перший варіант',isCorrect:true},{text:'Другий варіант',isCorrect:false}]}))
}).test;
const normaliseAnswers=answers=>Object.fromEntries(Object.entries(answers).map(([id,value])=>[id,Array.isArray(value)?Array.from(value):[value]]));
const expected=Object.fromEntries(test.questions.map((q,i)=>[String(q.id),[String(q.answers[i%2].id)]]));
const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'lk-exam-windows-'));
const data=path.join(scratch,'data'),programs=path.join(scratch,'programs');
const stub=path.join(programs,'Microsoft','Edge','Application','msedge.exe');
await fs.mkdir(data);
await fs.mkdir(path.dirname(stub),{recursive:true});
// The host launches its normal local listener. The test owns the Chromium context.
await fs.copyFile(path.join(process.env.SystemRoot,'System32','whoami.exe'),stub);
const launchFile=path.join(data,'NRKKomisiiaPC','launch.txt');
const calls=[],errors=[],checks=[];
let host,browser,window,page,offline=false,loseAcknowledgement=false;
function passed(name){checks.push(name);console.log('PASS '+name);}
async function until(read,message,timeout=45000){
 const end=Date.now()+timeout;
 while(Date.now()<end){const value=await read();if(value)return value;await delay(150);}
 throw Error(message);
}
async function closeHost(){
 if(window){await window.close();window=null;}
 if(host&&host.exitCode===null&&host.signalCode===null){
  const closed=new Promise(resolve=>host.once('exit',resolve));host.kill();await closed;
 }
 host=null;
}
async function openHost(){
 await fs.rm(launchFile,{force:true});
 host=spawn(exe,[],{stdio:'ignore',windowsHide:true,env:{...process.env,LOCALAPPDATA:data,ProgramFiles:programs,'ProgramFiles(x86)':programs}});
 let startError;host.on('error',error=>{startError=error;});
 const url=await until(async()=>{
  if(startError)throw startError;
  assert.equal(host.exitCode,null,'The Windows host exited during launch');
  try{return new URL((await fs.readFile(launchFile)).toString('utf16le').replace(/\0+$/,''));}
  catch(error){if(error.code==='ENOENT'||error.code==='ERR_INVALID_URL')return false;throw error;}
 },'The EXE did not publish its local address');
 assert.equal(url.hostname,'127.0.0.1');
 window=await browser.newContext({viewport:{width:1440,height:1000},serviceWorkers:'block'});
 await window.route('**/*',async route=>{
  const request=route.request(),target=new URL(request.url());
  if(target.origin!==url.origin){await route.abort('blockedbyclient');return;}
  if(target.pathname.startsWith('/updates/')){
   await route.fulfill({json:{ok:true,state:2,message:'Тестова перевірка оновлень'}});return;
  }
  if(target.pathname!=='/rpc'){await route.continue();return;}
  const envelope=request.postDataJSON();
  const finish=envelope.path==='/api/exam-session/finish';
  calls.push({path:envelope.path,offline,body:finish?envelope.body:undefined});
  if(offline){await route.abort('internetdisconnected');return;}
  const reply=server.doPost({postData:{contents:request.postData()}}).text;
  if(finish&&loseAcknowledgement){loseAcknowledgement=false;await route.abort('connectionreset');return;}
  await route.fulfill({contentType:'application/json',body:reply});
 });
 page=await window.newPage();
 page.on('pageerror',error=>errors.push(error.message));
 await page.goto(url.href);
 await page.locator('#app').waitFor();
}
const account=()=>page.evaluate(async()=>{
 const {account}=await import('/app.js');
 const a=account();
 return {run:a.run?.finishCheckpoint??null,submission:a.run?.submissionId,results:a.results||[],backups:a.examBackups||[]};
});
try{
 browser=await chromium.launch({headless:true});
 await openHost();
 await page.locator('button[data-role="cadet"]').click();
 await page.locator('[name=username]').fill(username);
 await page.locator('[name=password]').fill(password);
 await page.locator('[name=group]').selectOption({label:group.name});
 await page.locator('#auth-form button.primary').click();
 await page.getByRole('heading',{name:/Вітаємо/}).waitFor();
 await page.locator('[data-action=nav][data-page=tests]').first().click();
 await page.locator('[data-action=start][data-id="'+test.id+'"]').click();
 await page.locator('#modal button.primary').click();
 for(let i=0;i<test.questions.length;i++){
  const answer=expected[String(test.questions[i].id)][0];
  await page.locator('[data-run-answer="'+answer+'"]').check();
  if(i<test.questions.length-1)await page.locator('[data-action=next]').click();
 }
 offline=true;
 await page.locator('[data-action=finish]').click();
 await page.locator('#modal button.primary').click();
 await until(()=>calls.some(call=>call.path==='/api/exam-session/finish'&&call.offline),'No finish was attempted while disconnected');
 const pending=await account();
 assert.deepEqual(normaliseAnswers(pending.run.answers),expected);
 assert.ok(pending.submission);
 assert.equal(api('GET','/api/my-results',cadet.token).results.filter(r=>String(r.testId)===String(test.id)).length,0);
 passed('The actual Windows UI selected 50 answers and attempted finish without a connection');

 await closeHost();
 await openHost();
 const restored=await until(async()=>{const value=await account();return value.run&&value;},'Restart did not restore the pending finish from disk');
 assert.equal(restored.submission,pending.submission);
 assert.deepEqual(normaliseAnswers(restored.run.answers),expected);
 passed('The same pending finish and all 50 answers survived an actual EXE restart while offline');

 loseAcknowledgement=true;
 offline=false;
 const saved=await until(async()=>{
  const value=await account();
  return !value.run&&value.results.find(r=>String(r.testId)===String(test.id));
 },'The EXE did not confirm a result after reconnection and a lost acknowledgement',80000);
 assert.equal(loseAcknowledgement,false);
 const serverResults=api('GET','/api/my-results',cadet.token).results.filter(r=>String(r.testId)===String(test.id));
 assert.deepEqual(serverResults.map(r=>String(r.id)),[String(saved.id)]);
 const review=api('GET','/api/results/'+saved.id+'/review',cadet.token).review;
 assert.equal(review.length,50);
 const document=api('GET','/api/exam-session',cadet.token,{knownTestId:String(test.id),knownSubmissionId:pending.submission,examPauseProtocol:1}).document;
 assert.deepEqual(normaliseAnswers(document.value.answers),expected);
 assert.equal((await account()).backups.length,0);
 await closeHost();
 await openHost();
 await until(async()=>(await account()).results.filter(r=>String(r.id)===String(saved.id)).length===1,'The confirmed result did not survive the second restart');
 assert.deepEqual(errors,[]);
 passed('After reconnection and one lost acknowledgement, exactly one confirmed result retained all 50 answers');
 await fs.writeFile(report,JSON.stringify({status:'passed',productionRequests:0,questions:50,results:1,checks},null,2)+'\n');
}catch(error){
 console.error(JSON.stringify({checks,error:error.message,errors,calls:calls.map(({path,offline})=>({path,offline})).slice(-25)}));
 throw error;
}finally{
 await closeHost();
 if(browser)await browser.close();
 await fs.rm(scratch,{recursive:true,force:true,maxRetries:5,retryDelay:150});
}
