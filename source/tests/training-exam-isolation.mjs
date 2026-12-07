// Actual controllers and app adapters against isolated Apps Script and Sheets.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as C from '../web/core.js';
import {createAccountSync} from '../web/account-sync.js';
import {createExamSession} from '../web/exam-session.js';

const {context, instructorToken, credential}=await import('./fixtures/server_model.mjs');
const app=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
const checks=[];
const check=async(name,run)=>{await run();checks.push(name);console.log('PASS '+name);};
const clone=structuredClone;
function api(method,path,body={},token=instructorToken){
 const reply=JSON.parse(context.doPost({postData:{contents:JSON.stringify(C.payload(method,path,token,body))}}).text);
 if(!reply.ok)throw Object.assign(Error(reply.error),{code:reply.code});
 return reply;
}
const group=api('POST','/api/instructor/groups',{name:'Між ПК — ізольована перевірка'}).group;
const owner=api('POST','/api/register',{username:'training-exam-separation',fullName:'Синтетичний курсант',groupId:group.id,...credential('synthetic-only-password')},'');
const createTest=(title,mode)=>api('POST','/api/instructor/tests',{title,mode,published:true,durationMinutes:30,
 questions:[{text:'Оберіть варіант',answers:[{text:'Так',isCorrect:true},{text:'Ні',isCorrect:false}]},
 {text:'Поясніть відповідь',type:'written',maxPoints:1,answers:[]}]}).test;
const training=createTest('Збережене тренування','training');
const exam=createTest('Окремий іспит','exam');
const submissionId='pc-'+crypto.randomUUID();
const started=api('POST',`/api/tests/${training.id}/start`,{submissionId},owner.token);
const original={test:started.test,startPermit:started.startPermit,submissionId,userId:String(owner.user.id),
 answers:{[training.questions[0].id]:String(training.questions[0].answers[0].id),[training.questions[1].id]:'Збережений точний текст\nДругий рядок'},
 index:1,startedUptime:10000,launchId:'training-old-window',lastElapsed:32,exitCount:0};
const cloud=()=>api('GET','/api/account-state/document',{key:'training'},owner.token).document;
function deferred(){let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};}
function pc(initial={}){
 const a={run:null,tests:[training,exam],pending:[],results:[],...clone(initial)};
 const calls=[];
 let disk=clone(a),hook=null,network=true;
 const rpc=async(method,path,body,token)=>{
  calls.push({method,path,body:clone(body)});
  if(!network)throw Object.assign(Error('Synthetic offline'),{code:'NETWORK'});
  const send=()=>api(method,path,body,token);
  return hook?hook({method,path,body,send}):send();
 };
 const device=crypto.randomUUID(),persist=async()=>{disk=clone(a);};
 const env=vm.createContext({C,S:{session:owner},instructor:()=>false,page:'home',id:C.id,rpc,
  cloudRenderNeeded:false,uptime:()=>50000,clock:{launchId:device}});
 for(const name of ['accountSyncAvailable','accountDocuments','applyAccountDocument']){
  const start=app.search(new RegExp(`^(?:async )?function ${name}\\(`,'m'));
  if(name==='accountSyncAvailable'&&start<0)continue;
  assert.ok(start>=0,name);
  const end=app.slice(start+1).search(/\n(?:(?:async )?function |let examSaveTimer)/);
  assert.ok(end>=0,name);vm.runInContext(app.slice(start,start+1+end),env);
 }
 const sync=createAccountSync({session:()=>owner,account:()=>a,snapshot:env.accountDocuments,apply:env.applyAccountDocument,
  canSyncAccount:env.accountSyncAvailable,rpc,persist,delay:60000});
 const controller=createExamSession({session:()=>owner,account:()=>a,deviceId:()=>device,rpc,persist,now:()=>50000,
  completed:async reply=>{a.results.push(reply.result);}});
 return {a,calls,sync,controller,persist,disk:()=>disk,hook:f=>{hook=f;},network:on=>{network=on;}};
}
const pcs=[];
function startPC(initial){const c=pc(initial);pcs.push(c);return c;}
const a=startPC({run:original}),b=startPC();
try{
 await a.sync.sync(true);
 const committed=cloud(),saved=committed.value;
 assert.equal(committed.revision,1);
 assert.deepEqual(saved.answers,original.answers);
 await b.controller.start(exam.id);
 const examState=clone(b.a.run);
 await check('A remote exam never replaces the training already open on the first PC',async()=>{
  a.calls.length=0;
  await a.controller.discover();await a.controller.background();await a.controller.claim();
  await assert.rejects(()=>a.controller.start(exam.id),e=>e.code==='TRAINING_IN_PROGRESS');
  assert.deepEqual(a.a.run,original);assert.deepEqual(a.disk().run,original);
  assert.deepEqual(a.calls,[]);
 });
 await check('Forced refresh and manual conflict actions cannot erase cloud training while the second PC is in an exam',async()=>{
  b.calls.length=0;
  await b.sync.sync(true);
  assert.deepEqual(b.calls,[]);assert.deepEqual(cloud(),committed);
  // Model an older client's acknowledged shadow and conflict in its local profile.
  b.a.pcSync={revisions:{training:committed.revision},shadow:{training:clone(saved)},requests:{},
   cursor:api('GET','/api/account-state',{},owner.token).cursor,conflicts:{training:clone(committed)}};
  const before=clone(b.a.pcSync);
  await b.sync.resolve('training','local');await b.sync.resolve('training','remote');await b.sync.sync(true);
  assert.deepEqual(b.calls,[]);assert.deepEqual(b.a.pcSync,before);assert.deepEqual(cloud(),committed);
  assert.deepEqual(b.a.run,examState);
  delete b.a.pcSync.conflicts.training;
 });
 await check('An exam reply already in flight cannot replace training restored while waiting',async()=>{
  const c=startPC(),waiting=deferred(),release=deferred();
  c.hook(async ({send})=>{const response=send();waiting.resolve();await release.promise;return response;});
  const flight=c.controller.discover();await waiting.promise;
  c.a.run=clone(original);await c.persist();release.resolve();await flight;
  assert.deepEqual(c.a.run,original);assert.deepEqual(c.disk().run,original);
 });
 await check('A cloud reply already in flight has no effect after an exam opens',async()=>{
  const c=startPC(),waiting=deferred(),release=deferred();
  c.hook(async ({path,send})=>{const response=send();if(path.endsWith('/document')){waiting.resolve();await release.promise;}return response;});
  const flight=c.sync.sync(true);await waiting.promise;
  c.a.run=clone(examState);await c.persist();release.resolve();await flight;
  assert.deepEqual(c.a.run,examState);assert.equal(c.a.pcSync.revisions.training,undefined);
  assert.equal(c.calls.some(r=>r.method==='POST'),false);assert.deepEqual(cloud(),committed);
 });
 await check('A stale catalogue or offline refresh leaves the cloud copy intact and recovery resumes later',async()=>{
  const c=startPC({tests:[]});
  await c.sync.sync(true);assert.match(c.sync.status().error,/Оновіть список тестів/);
  assert.deepEqual(cloud(),committed);assert.equal(c.a.pcSync.revisions.training,undefined);assert.equal(c.a.run,null);
  c.a.tests=[training,exam];c.network(false);await c.sync.sync(true);assert.deepEqual(cloud(),committed);
  c.network(true);await c.sync.sync(true);
  assert.deepEqual(c.a.run.answers,original.answers);assert.equal(c.a.run.index,original.index);
  assert.equal(c.a.run.startPermit,original.startPermit);assert.equal(c.a.run.submissionId,submissionId);
 });
 await check('Finishing the exam restores the same training even with an old acknowledged revision',async()=>{
  await b.controller.finish();assert.equal(b.a.run,null);
  await b.sync.sync(true);
  assert.deepEqual(b.a.run.answers,original.answers);assert.equal(b.a.run.index,original.index);
  assert.equal(b.a.run.submissionId,submissionId);assert.equal(b.a.run.startPermit,original.startPermit);
  assert.deepEqual(cloud(),committed);
 });
 await check('A verified training result clears its own synced checkpoint without erasing the result',async()=>{
  const body=C.submission(a.a.run,50000);
  a.a.pending=[{body}];a.a.run=null;
  await a.sync.sync(true);
  assert.deepEqual(cloud(),committed,'An unacknowledged local result cannot clear the cloud checkpoint');
  const {result}=api('POST','/api/results',body,owner.token);
  const fresh=startPC({results:[result]});
  await fresh.sync.sync(true);
  assert.equal(fresh.a.run,null);
  assert.equal(cloud().value,null);assert.equal(cloud().revision,committed.revision+1);
  assert.deepEqual(JSON.parse(context.resultRecordById_(result.id).row[13])[training.questions[1].id],original.answers[training.questions[1].id]);
 });
}finally{for(const c of pcs)c.sync.reset();}
console.log(JSON.stringify({status:'passed',passed:checks.length,productionRequests:0}));
