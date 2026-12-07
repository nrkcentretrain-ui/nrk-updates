import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createExamSession} from '../web/exam-session.js';
process.env.LITAKOVA_SERVER_SOURCE=new URL('../Code.gs',import.meta.url).pathname;
const {api,context,instructorToken,credential}=await import('./fixtures/server_model.mjs');
const checks=[],pcs=[];
const check=async(name,work)=>{await work();checks.push(name);console.log('PASS '+name);};
const copy=x=>JSON.parse(JSON.stringify(x));
let serverTime=Date.now();
context.Date=class extends Date{constructor(...args){super(...(args.length?args:[serverTime]));}static now(){return serverTime;}};
const advance=ms=>{serverTime+=ms;for(const p of pcs)p.ticks+=ms;};
const group=api('POST','/api/instructor/groups',instructorToken,{name:'Пауза — група А'}).group;
const groupB=api('POST','/api/instructor/groups',instructorToken,{name:'Пауза — група Б'}).group;
let serial=0;
function person(g=group){const n=++serial;return api('POST','/api/register','',{username:'pause-check-'+n,fullName:'Умовний Курсант '+n,groupId:g.id,...credential('Synthetic-pause-only-'+n)});}
const makeTest=(durationMinutes=60)=>api('POST','/api/instructor/tests',instructorToken,{title:'Іспит паузи '+(++serial),mode:'exam',durationMinutes,published:true,description:'[[LK-RANDOM:N]]',questions:[{text:'Виберіть варіант',answers:[{text:'Перший',isCorrect:true},{text:'Другий',isCorrect:false}]},{type:'written',text:'Поясніть відповідь',maxPoints:2,rubric:'Приватний критерій',answers:[]}]}).test;
function computer(owner=person(),initial={},device=crypto.randomUUID()){
 const p={ticks:10000,online:true,hook:null,disk:null,failDisk:false,completed:[],calls:[],owner,device,a:{run:null,results:[],...copy(initial)}};
 p.controller=createExamSession({session:()=>owner,account:()=>p.a,deviceId:()=>device,now:()=>p.ticks,persist:async()=>{if(p.failDisk)throw Object.assign(Error('Synthetic disk fault'),{code:'STORAGE_WRITE'});p.disk=copy(p.a);},completed:async r=>{p.completed.push(r);},rpc:async(method,path,body,token)=>{
  if(!p.online)throw Object.assign(Error('Synthetic offline'),{code:'NETWORK'});
  const reply=api(method,path,token,body),call={method,path,body:copy(body),reply};p.calls.push(call);return p.hook?p.hook(call):reply;
 }});pcs.push(p);return p;
}
const state=(g=group,token=instructorToken)=>api('GET','/api/instructor/exam-pauses',token,{groupId:g.id});
const command=(action,g=group,requestId=crypto.randomUUID(),expectedRevision=state(g).revision)=>({groupId:g.id,action,requestId,expectedRevision});
const send=(body,token=instructorToken)=>api('POST','/api/instructor/exam-pauses',token,body);
const change=(action,g=group)=>send(command(action,g));
const read=p=>api('GET','/api/exam-session',p.owner.token,{examPauseProtocol:1}).document;
function body(p,extra={}){const d=read(p),v=d.value;return {examPauseProtocol:1,deviceId:p.device,submissionId:v.submissionId,expectedRevision:d.revision,fence:v.fence,requestId:crypto.randomUUID(),pauseRevision:v.pauseRevision,checkpoint:{answers:copy(v.answers),index:0,exitCount:0},...extra};}
const direct=(p,action,b=body(p))=>api('POST','/api/exam-session/'+action,p.owner.token,b);
const a=computer(),b=computer(),outside=computer(person(groupB)),test=makeTest();
await a.controller.start(test.id);await b.controller.start(test.id);await outside.controller.start(test.id);
const initialDeadline=a.a.run.deadline;

await check('Only instructors can read and change group pauses; invalid revisions are rejected',()=>{
 assert.throws(()=>state(group,a.owner.token),x=>x.code==='FORBIDDEN');
 assert.throws(()=>send(command('pause'),a.owner.token),x=>x.code==='FORBIDDEN');
 assert.throws(()=>state(group,''),x=>x.code==='SESSION_EXPIRED');
 assert.throws(()=>send({...command('pause'),expectedRevision:'0'}),x=>x.code==='BAD_REQUEST');
 assert.equal(state().revision,0);
});
let firstPause;
await check('One shared pause freezes every active exam in the group without rewriting cadet documents',async()=>{
 advance(25*60000);a.a.run.answers[test.questions[1].id]='Текст перед тривогою';
 const revisions=[read(a).revision,read(b).revision];firstPause=command('pause');send(firstPause);
 assert.equal(read(a).revision,revisions[0]);assert.equal(read(b).revision,revisions[1]);
 assert.ok(read(a).value.pausedAt);assert.equal(read(outside).value.pausedAt,0);
 await a.controller.discover();assert.equal(a.controller.editable(),false);assert.equal(a.controller.status().pending,false);
 assert.equal(read(a).value.answers[test.questions[1].id],'Текст перед тривогою');
 assert.equal(a.a.run.deadline-a.a.run.startedAt-a.controller.elapsed()*1000,35*60000);
});
await check('A paused timer stays frozen across a long interruption and the app cannot finish it',async()=>{
 const elapsed=a.controller.elapsed();advance(60*60000);assert.equal(a.controller.elapsed(),elapsed);assert.equal(a.controller.expired(),false);
 await assert.rejects(()=>a.controller.finish(),x=>x.code==='EXAM_PAUSED');
 const before=read(a),r=direct(a,'save',body(a,{pauseCheckpoint:true,checkpoint:{answers:{[test.questions[1].id]:'Зміна під час паузи'},index:0,exitCount:0}}));
 assert.equal(r.document.checkpointAccepted,false);assert.equal(read(a).revision,before.revision);assert.equal(read(a).value.answers[test.questions[1].id],'Текст перед тривогою');
 assert.equal(direct(a,'finish').completion,undefined);
});
await check('New exams are blocked during a pause; training and other groups remain available',async()=>{
 const fresh=computer();await assert.rejects(()=>fresh.controller.start(test.id),x=>x.code==='EXAM_PAUSED');
 assert.equal(api('GET','/api/tests',fresh.owner.token).tests.some(t=>t.id===test.id),true);
 assert.equal(read(outside).value.pausedAt,0);
 const training=api('POST','/api/instructor/tests',instructorToken,{title:'Тренування під час паузи',mode:'training',published:true,questions:[{text:'Питання',answers:[{text:'Так',isCorrect:true},{text:'Ні',isCorrect:false}]}]}).test;
 assert.ok(api('POST','/api/tests/'+training.id+'/start',fresh.owner.token,{submissionId:'pc-'+crypto.randomUUID()}).startPermit);
});
await check('Retrying a pause command is idempotent and competing commands require the latest revision',()=>{
 const before=state();assert.equal(send(firstPause).alreadyApplied,true);assert.equal(state().revision,before.revision);
 assert.throws(()=>send({...firstPause,action:'resume'}),x=>x.code==='REQUEST_CONFLICT');
 assert.throws(()=>send(command('resume',group,crypto.randomUUID(),0)),x=>x.code==='REVISION_CONFLICT');
});
await check('An old client cannot submit answers through a paused exam',()=>{
 const old=body(a);delete old.examPauseProtocol;delete old.pauseRevision;
 assert.throws(()=>direct(a,'save',old),x=>x.code==='UPDATE_REQUIRED');
});
await check('A restart retains the pause and the saved answers without restarting the allowance',async()=>{
 const restarted=computer(a.owner,a.disk,a.device);await restarted.controller.discover();
 assert.equal(restarted.controller.editable(),false);assert.equal(restarted.a.run.deadline,initialDeadline);
 assert.equal(restarted.a.run.answers[test.questions[1].id],'Текст перед тривогою');
 assert.equal(restarted.controller.elapsed(),a.controller.elapsed());
});
await check('Resume adds exactly the interruption duration and keeps 35 remaining minutes',async()=>{
 const resumed=change('resume');assert.equal(resumed.pausedAt,0);await a.controller.sync();
 assert.equal(a.a.run.deadline,initialDeadline+60*60000);assert.equal(a.controller.editable(),true);
 assert.equal(a.a.run.deadline-a.a.run.startedAt-a.controller.elapsed()*1000,35*60000);
 send(firstPause);assert.equal(state().pausedAt,0,'An old acknowledged pause command must not pause again');
 advance(60000);assert.equal(a.a.run.deadline-a.a.run.startedAt-a.controller.elapsed()*1000,34*60000);
});
await check('Repeated pauses accumulate once and the recorded duration excludes all paused time',async()=>{
 change('pause');await a.controller.sync();advance(15*60000);change('resume');await a.controller.sync();
 assert.equal(a.a.run.deadline,initialDeadline+75*60000);advance(60000);await a.controller.finish();
 assert.equal(a.a.run,null);assert.equal(a.completed.at(-1).result.durationSeconds,27*60);
 assert.equal(a.completed.at(-1).review.find(q=>q.questionId===test.questions[1].id).text,'Текст перед тривогою');
});
await check('An exam that expired before the pause is never revived',async()=>{
 const expired=computer(),short=makeTest(1);await expired.controller.start(short.id);const deadline=expired.a.run.deadline;advance(61000);change('pause');
 assert.equal(read(expired).value.pausedAt,0);assert.equal(read(expired).value.deadline,deadline);
 await expired.controller.finish();assert.equal(expired.completed.at(-1).result.durationSeconds,60);assert.equal(expired.calls.at(-1).reply.document.value.status,'completed');change('resume');
});
await check('A late automatic finish discovers the remote pause instead of prematurely submitting',async()=>{
 const p=computer(),short=makeTest(1);await p.controller.start(short.id);p.a.run.answers[short.questions[1].id]='Останній локальний текст';
 advance(30000);change('pause');advance(45000);await p.controller.finish();
 assert.equal(p.completed.length,0);assert.ok(p.a.run.pausedAt);assert.equal(p.a.run.finishRequested,undefined);
 assert.equal(read(p).value.answers[short.questions[1].id],'Останній локальний текст');change('resume');await p.controller.sync();
 assert.equal(p.controller.expired(),false);assert.equal(p.a.run.deadline-p.a.run.startedAt-p.controller.elapsed()*1000,30000);
});
await check('A pause and resume missed offline extend the deadline while retaining unsent answers',async()=>{
 const p=computer(),t=makeTest();await p.controller.start(t.id);p.online=false;p.a.run.answers[t.questions[1].id]='Офлайн відповідь';
 advance(30000);change('pause');advance(600000);change('resume');p.online=true;await p.controller.sync();
 assert.equal(p.a.run.pausedDurationMs,600000);assert.equal(read(p).value.answers[t.questions[1].id],'Офлайн відповідь');assert.equal(p.controller.status().pending,false);
});
await check('A lost frozen-checkpoint acknowledgement retries the identical request even after resume',async()=>{
 const p=computer(),t=makeTest();await p.controller.start(t.id);p.a.run.answers[t.questions[1].id]='Без втрати підтвердження';change('pause');
 let dropped=false;p.hook=call=>{if(call.path.endsWith('/save')&&call.body.pauseCheckpoint&&!dropped){dropped=true;throw Object.assign(Error('Lost frozen reply'),{code:'NETWORK'});}return call.reply;};
 await assert.rejects(()=>p.controller.discover(),/Lost frozen reply/);const pending=copy(p.a.examRequest),revision=read(p).revision;
 advance(120000);change('resume');p.hook=null;await p.controller.sync();
 assert.equal(p.calls.filter(c=>c.body.requestId===pending.requestId).length,2);assert.equal(read(p).revision,revision);assert.equal(p.a.examRequest,undefined);
 assert.equal(p.a.run.answers[t.questions[1].id],'Без втрати підтвердження');assert.equal(p.controller.editable(),true);
});
await check('A local storage failure cannot acknowledge or discard a frozen checkpoint',async()=>{
 const p=computer(),t=makeTest();await p.controller.start(t.id);p.a.run.answers[t.questions[1].id]='Локальний текст';change('pause');p.failDisk=true;
 await assert.rejects(()=>p.controller.discover(),/disk fault/);assert.equal(p.controller.editable(),false);assert.equal(read(p).value.frozenPauseId,undefined);
 p.failDisk=false;await p.controller.sync();assert.equal(read(p).value.answers[t.questions[1].id],'Локальний текст');assert.equal(p.controller.status().pending,false);change('resume');
});
await check('Moving a cadet to another group cannot bypass an unfinished paused exam',()=>{
 change('pause');assert.throws(()=>api('POST','/api/instructor/users/'+b.owner.user.id+'/group',instructorToken,{groupId:groupB.id,expectedGroupName:group.name}),x=>x.code==='ACTIVE_EXAM');change('resume');
});
await check('Retrying an old resume command cannot resume a newer emergency pause',()=>{
 change('pause');const resume=command('resume');send(resume);change('pause');const before=state();
 assert.equal(send(resume).alreadyApplied,true);assert.equal(state().revision,before.revision);assert.equal(state().pausedAt,before.pausedAt);change('resume');
});
await check('A pause beginning exactly at an expired deadline cannot grant new time',async()=>{
 const p=computer(),t=makeTest(1);await p.controller.start(t.id);advance(60000);change('pause');
 assert.equal(read(p).value.pausedAt,0);await p.controller.finish();assert.equal(p.completed.at(-1).result.durationSeconds,60);change('resume');
});
await check('Malformed pause metadata is rejected before changing the local answers or timing',async()=>{
 const p=computer(),t=makeTest();await p.controller.start(t.id);p.a.run.answers[t.questions[1].id]='Незбережений текст';const deadline=p.a.run.deadline;
 p.hook=call=>{const r=copy(call.reply);r.document.value.pausedDurationMs=5000;return r;};
 await assert.rejects(()=>p.controller.discover(),x=>x.code==='BAD_EXAM_STATE');assert.equal(p.a.run.deadline,deadline);assert.equal(p.a.run.answers[t.questions[1].id],'Незбережений текст');assert.equal(p.controller.status().pending,true);
});
await check('A legacy pre-update attempt is assigned its original group without resetting the deadline',async()=>{
 const p=computer(),t=makeTest();await p.controller.start(t.id);const user=context.findUserById_(p.owner.user.id),d=read(p),old=copy(context.examDocument_(user).value),deadline=d.value.deadline;
 for(const key of ['examGroupId','baseDeadline','pausedAt','pausedDurationMs','pauseId','pauseRevision'])delete old[key];
 context.pcStateWrite_(user,'exam-attempt',{value:old,expectedRevision:d.revision,requestId:crypto.randomUUID()});
 await p.controller.discover();assert.equal(p.a.run.deadline,deadline);assert.equal(p.a.run.examGroupId,String(group.id));
 change('pause');await p.controller.discover();assert.ok(p.a.run.pausedAt);advance(5000);change('resume');await p.controller.sync();assert.equal(p.a.run.deadline,deadline+5000);
});
await check('An automatic deadline result preserves the final local answers that the server could not accept',async()=>{
 const p=computer(),t=makeTest(1);await p.controller.start(t.id);p.a.run.answers[t.questions[1].id]='Остання відповідь до повільного надсилання';advance(61000);
 await p.controller.finish();assert.equal(p.a.run,null);assert.equal(p.completed[0].review.find(q=>q.questionId===t.questions[1].id).text,'');
 const backup=p.a.examBackups.find(x=>x.reason==='completion-mismatch'&&x.resultId===String(p.completed[0].result.id));
 assert.equal(backup.answers[t.questions[1].id],'Остання відповідь до повільного надсилання');assert.equal(backup.testId,String(t.id));assert.deepEqual(p.disk.examBackups,p.a.examBackups);
 const restarted=computer(p.owner,p.disk,p.device);assert.deepEqual(restarted.a.examBackups,p.a.examBackups);
});
await check('A second PC finalizes at the deadline while the first PC preserves its offline finish across restart',async()=>{
 const first=computer(),test=makeTest(1);await first.controller.start(test.id);
 const [choice,written]=test.questions,choiceId=String(choice.answers[0].id);
 const accepted='Синтетична відповідь до обриву',unsent='Синтетична відповідь, записана без мережі';
 first.a.run.answers={[choice.id]:[choiceId],[written.id]:accepted};await first.controller.sync();
 const submission=first.a.run.submissionId,deadline=first.a.run.deadline;
 first.online=false;advance(59000);
 first.a.run.answers[written.id]=unsent;
 await assert.rejects(()=>first.controller.finish(),x=>x.code==='NETWORK');
 assert.equal(first.disk.run.finishRequested,true);
 assert.equal(first.disk.run.finishCheckpoint.answers[written.id],unsent);
 advance(1000);
 const second=computer(first.owner);
 await second.controller.claim();
 assert.equal(second.a.run,null);
 assert.equal(second.completed.length,1);
 const result=second.completed[0].result;
 assert.equal(result.durationSeconds,60);
 assert.equal(second.completed[0].review.find(q=>q.questionId===written.id).text,accepted);
 assert.equal(read(second).value.deadline,deadline);
 const restarted=computer(first.owner,first.disk,first.device);
 await restarted.controller.sync();
 assert.equal(restarted.a.run,null);
 assert.equal(restarted.completed[0].result.id,result.id);
 const [backup]=restarted.disk.examBackups;
 assert.equal(backup.submissionId,submission);
 assert.equal(backup.resultId,String(result.id));
 assert.deepEqual(backup.answers,{[choice.id]:[choiceId],[written.id]:unsent});
 assert.deepEqual(backup.acceptedAnswers,{[choice.id]:choiceId,[written.id]:accepted});
 await restarted.controller.discover();
 assert.equal(restarted.completed.length,1);
 assert.equal(restarted.a.examBackups.length,1);
 assert.deepEqual(api('GET','/api/my-results',first.owner.token).results.filter(r=>String(r.testId)===String(test.id)).map(r=>r.id),[result.id]);
});
await check('Failed local preservation after a late completion cannot clear the final checkpoint',async()=>{
 const p=computer(),t=makeTest(1);await p.controller.start(t.id);p.a.run.answers[t.questions[1].id]='Не стирати після відповіді сервера';advance(61000);
 p.hook=call=>{if(call.reply.completion)p.failDisk=true;return call.reply;};
 await assert.rejects(()=>p.controller.finish(),x=>x.localSave===true);assert.equal(p.a.run.finishRequested,true);assert.equal(p.a.examRequest.action,'finish');assert.equal(p.completed.length,0);
 const request=p.a.examRequest.requestId;p.hook=null;p.failDisk=false;await p.controller.sync();assert.equal(p.a.run,null);assert.equal(p.a.examBackups[0].answers[t.questions[1].id],'Не стирати після відповіді сервера');
 assert.equal(p.calls.filter(c=>c.path.endsWith('/finish')&&c.body.requestId===request).length,2);assert.equal(p.a.examBackups.length,1);
});
await check('A 200-question local copy bounds optional context while preserving every unaccepted answer',async()=>{
 const p=computer(),t=api('POST','/api/instructor/tests',instructorToken,{title:'Велика резервна копія',mode:'exam',durationMinutes:1,published:true,questions:Array.from({length:200},(_,i)=>({text:'Питання '+i+' '+('Текст питання. '.repeat(60)),answers:[{text:'Варіант '+('Опис. '.repeat(80)),isCorrect:true},{text:'Інший',isCorrect:false}]}))}).test;
 await p.controller.start(t.id);p.a.run.answers=Object.fromEntries(p.a.run.test.questions.map(q=>[q.id,q.answers[0].id]));const answers=copy(p.a.run.answers);advance(61000);await p.controller.finish();
 const backup=p.a.examBackups[0];assert.deepEqual(backup.answers,answers);assert.equal(backup.questions.length,200);assert.ok(JSON.stringify(backup.questions).length<90000);assert.equal(backup.questionContextTruncated,true);assert.equal(backup.questions.some(q=>Object.hasOwn(q,'isCorrect')||q.answers.some(a=>Object.hasOwn(a,'isCorrect'))),false);
});
const report={status:'passed',passed:checks.length,checks,backend:'actual Code.gs with isolated synthetic Sheets',controller:'actual exam-session.js',productionRequests:0};
fs.mkdirSync(new URL('../verification/',import.meta.url),{recursive:true});fs.writeFileSync(new URL('../verification/exam-pause.json',import.meta.url),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
