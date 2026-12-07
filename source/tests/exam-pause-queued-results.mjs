import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as C from '../web/core.js';
import {createExamSession} from '../web/exam-session.js';

process.env.LITAKOVA_SERVER_SOURCE=new URL('../Code.gs',import.meta.url).pathname;
const {context,instructorToken,credential}=await import('./fixtures/server_model.mjs');

const startTime=Date.now();
let time=startTime;
class TestDate extends Date {
 constructor(...args){super(...(args.length?args:[time]));}
 static now(){return time;}
}
context.Date=TestDate;

function api(method,path,body={},token=instructorToken){
 const reply=JSON.parse(context.doPost({postData:{contents:JSON.stringify(C.payload(method,path,token,body))}}).text);
 if(!reply.ok)throw Object.assign(Error(reply.error),{code:reply.code});
 return reply;
}

const group=api('POST','/api/instructor/groups',{name:'Ізольована група перевірки черги'}).group;
const session=api('POST','/api/register',{username:'pause-queue-check',fullName:'Умовний Курсант',groupId:group.id,...credential('synthetic-pause-queue')},'');
const createTest=(title,mode)=>api('POST','/api/instructor/tests',{
 title,mode,durationMinutes:30,published:true,description:'[[LK-RANDOM:N]]',
 questions:[{text:'Синтетичне питання',answers:[{text:'Так',isCorrect:true},{text:'Ні',isCorrect:false}]}]
}).test;
const training=createTest('Попереднє тренування','training');
const exam=createTest('Поточний іспит','exam');
const submissionId='pc-'+crypto.randomUUID();
const permitReply=api('POST',`/api/tests/${training.id}/start`,{submissionId},session.token);
const pending={
 body:C.submission({test:permitReply.test,startPermit:permitReply.startPermit,submissionId,
  answers:{[training.questions[0].id]:training.questions[0].answers[0].id},startedUptime:0},10000),
 testTitle:training.title,userId:String(session.user.id),createdAt:time,attempts:5,failure:'Умовний обрив зв’язку',
 failureCode:'NETWORK',deliveryRetry:{kind:'network',attempt:5},nextAt:time+180000
};
const a={run:null,pending:[pending],results:[],fullTests:{},reviews:{}};
const calls=[];
let disk,resultFailure='';
const rpc=async(method,path,body,token)=>{
 calls.push({method,path,body:structuredClone(body)});
 if(path==='/api/results'&&resultFailure)throw Object.assign(Error('Умовна черга запису'),{code:resultFailure});
 return api(method,path,body,token);
};
const persist=async()=>{disk=structuredClone(a);};
const examSession=createExamSession({session:()=>session,account:()=>a,deviceId:()=> 'queue-check-exam-pc',
 rpc,persist,now:()=>time-startTime,random:()=>0});

// Run the production queue and background scheduler, with only their browser
// globals and host transport replaced by a synthetic account and Sheets model.
const app=fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8');
const first=app.indexOf('async function syncQueue('),end=app.indexOf('\nfunction download(',first);
assert.ok(first>=0&&end>first,'Could not locate the application queue and scheduler');
const ui=vm.createContext({
 C,Date:TestDate,S:{session},account:()=>a,user:()=>session.user,instructor:()=>false,alive:()=>true,id:C.id,rpc,persist,examSession,
 page:'runner',lastError:'',lastResult:null,updateApplying:false,updateData:{},working:false,refreshing:false,rpcFlights:0,syncing:false,
 diskWriter:{status:()=>({error:''})},journalError:'',render:()=>{},toast:()=>{},
 accountSync:{sync:async()=>assert.fail('Account polling should not run while the exam is active')},
 publicTableSync:{tick:async()=>assert.fail('Report polling should not run while the exam is active')}
});
vm.runInContext(app.slice(first,end),ui,{filename:'app.js (queue and scheduler)'});

await examSession.start(exam.id);
time+=15000;
const runningState=api('GET','/api/instructor/exam-pauses',{groupId:group.id});
const pause=api('POST','/api/instructor/exam-pauses',{groupId:group.id,action:'pause',requestId:crypto.randomUUID(),expectedRevision:runningState.revision});
const queuedSnapshot=structuredClone(pending);
assert.equal(examSession.editable(),true);
calls.length=0;
await ui.backgroundTick();
assert.equal(a.run.pausedAt,pause.pausedAt,'A deferred result retry must not prevent receipt of the exam pause');
assert.equal(examSession.editable(),false);
assert.equal(disk.run.pausedAt,pause.pausedAt);
assert.deepEqual(a.pending,[queuedSnapshot]);
assert.deepEqual(disk.pending,[queuedSnapshot]);
assert.deepEqual(calls.map(({method,path})=>[method,path]),[
 ['GET','/api/exam-session'],['POST','/api/exam-session/save']
], 'Read the pause and freeze the checkpoint, without prematurely retrying the old result');
assert.equal(calls[1].body.pauseCheckpoint,true);
assert.equal(calls[1].body.pauseRevision,pause.revision);
assert.equal(a.run.frozenPauseId,a.run.pauseId);
console.log('PASS A deferred old result does not postpone an instructor pause or the frozen checkpoint');

calls.length=0;
await ui.backgroundTick();
assert.deepEqual(calls,[],'An immediate follow-up must honor both retry and pause polling intervals');
assert.deepEqual(a.pending,[queuedSnapshot]);
console.log('PASS An immediate background pass adds no requests or retry state changes');

time=pending.nextAt;
await ui.deliveryTick();
const resultPosts=calls.filter(x=>x.method==='POST'&&x.path==='/api/results');
assert.equal(resultPosts.length,1);
assert.deepEqual(resultPosts[0].body,queuedSnapshot.body,'Deliver the original queued result once it is due');
assert.equal(a.pending.length,0);
assert.equal(disk.pending.length,0);
assert.equal(a.results.some(result=>String(result.testId)===String(training.id)),true);
assert.equal(a.run.pausedAt,pause.pausedAt);
assert.equal(examSession.editable(),false);
console.log('PASS A due old result is delivered with its original body while the exam remains paused');

const secondTraining=createTest('Друге попереднє тренування','training');
const secondId='pc-'+crypto.randomUUID();
const secondPermit=api('POST',`/api/tests/${secondTraining.id}/start`,{submissionId:secondId},session.token);
const secondBody=C.submission({test:secondPermit.test,startPermit:secondPermit.startPermit,submissionId:secondId,
 answers:{[secondTraining.questions[0].id]:secondTraining.questions[0].answers[0].id},startedUptime:0},10000);
api('POST','/api/instructor/exam-pauses',{groupId:group.id,action:'resume',requestId:crypto.randomUUID(),expectedRevision:pause.revision});
time+=60000;
await ui.backgroundTick();
assert.equal(examSession.editable(),true);
time+=60000;
const currentState=api('GET','/api/instructor/exam-pauses',{groupId:group.id});
const secondPause=api('POST','/api/instructor/exam-pauses',{
 groupId:group.id,action:'pause',requestId:crypto.randomUUID(),expectedRevision:currentState.revision
});
a.pending.push({body:secondBody,testTitle:secondTraining.title,userId:String(session.user.id),attempts:0,nextAt:time,createdAt:time});
calls.length=0;
resultFailure='BUSY';
await ui.backgroundTick();
assert.equal(a.run.pausedAt,secondPause.pausedAt,'A due result retry must not starve an active exam');
assert.equal(examSession.editable(),false);
assert.deepEqual(calls.map(({method,path})=>[method,path]),[
 ['GET','/api/exam-session'],['POST','/api/exam-session/save'],['POST','/api/results']
]);
assert.equal(a.pending.length,1);
assert.deepEqual(a.pending[0].body,secondBody);
assert.equal(a.pending[0].attempts,1);
assert.equal(a.pending[0].failureCode,'BUSY');
assert.ok(a.pending[0].nextAt>time);
assert.deepEqual(disk.pending,a.pending);
console.log('PASS A busy old result keeps its retry while a new instructor pause takes effect');
