import {nextDeliveryRetry,examRetryDelay,validateResult,isWritten,choiceIds} from './core.js';
const copy=x=>JSON.parse(JSON.stringify(x));
const checkpoint=r=>({answers:copy(r.answers||{}),index:r.index||0,exitCount:r.exitCount||0});
const encode=x=>JSON.stringify(x);
const sameAnswer=(q,a,b)=>isWritten(q)?String(a??'').replace(/\u0000/g,'')===String(b??'').replace(/\u0000/g,''):encode(choiceIds(q,a))===encode(choiceIds(q,b));
const sameAnswers=(test,a,b)=>test.questions.every(q=>sameAnswer(q,a?.[q.id],b?.[q.id]));
function backupContext(test,local,accepted){
 let budget=60000,limited=false;
 const text=(value,max)=>{const raw=String(value??''),n=Math.min(budget,max,raw.length);budget-=n;if(n<raw.length)limited=true;return raw.slice(0,n)+(n<raw.length?'…':'');};
 const questions=test.questions.filter(q=>!sameAnswer(q,local?.[q.id],accepted?.[q.id])).map(q=>{
  const selected=isWritten(q)?[]:[...new Set([...choiceIds(q,local?.[q.id]),...choiceIds(q,accepted?.[q.id])])];
  return {id:String(q.id),text:text(q.text,1000),type:q.type,answers:(q.answers||[]).filter(a=>selected.includes(String(a.id))).map(a=>({id:String(a.id),text:text(a.text,300)}))};
 });
 return {questions,questionContextTruncated:limited};
}
export function createExamSession({session,account,deviceId,rpc,persist,now,changed=()=>{},completed=async()=>{},uuid=()=>crypto.randomUUID(),random=Math.random,pause=ms=>new Promise(resolve=>setTimeout(resolve,ms))}){
 let flight=Promise.resolve(),busy=false,error='',anchor=null,readyToken='',generation=0;
 let backgroundFlight=null,nextSyncAt=0,failures=0,retryState=null;
 let finishFlight=null,finishSaves=new WeakMap();
 let localSaves=0,localSaved=0;
 const requestTimes=new WeakMap();
 const current=s=>s&&session()?.token===s.token&&String(session()?.user.id)===String(s.user.id);
 async function persistLocal(){const n=++localSaves,epoch=generation;try{const value=await persist();if(epoch===generation)localSaved=Math.max(localSaved,n);return value;}catch(x){x.localSave=true;throw x;}}
 function saveFinishIntent(r){
  const pending=account().examRequest;
  const previous=pending?.action==='finish'&&pending.submissionId===r.submissionId&&pending.fence===r.fence?pending:null;
  r.finishCheckpoint??=previous?copy(previous.checkpoint):checkpoint(r);
  r.finishRequestId??=previous?.requestId||uuid();
  r.finishRequested=true;
  const saves=finishSaves;
  let saved=saves.get(r);
  if(!saved){
   saved=Promise.resolve().then(persistLocal).catch(x=>{if(saves.get(r)===saved)saves.delete(r);throw x;});
   saves.set(r,saved);
  }
  return saved;
 }
 function validate(reply,s){
  const d=reply?.document,v=d?.value;
  if(reply?.examProtocol==null)throw Object.assign(Error('Сервер не повернув дані іспиту. Спробуйте ще раз; збережені відповіді залишаються на ПК.'),{code:'BAD_EXAM_RESPONSE'});
  const testId=v?.test?.id;
  if(v&&(!['string','number'].includes(typeof testId)||!String(testId)||String(testId)==='0'))throw Object.assign(Error('Сервер не підтвердив тест цієї спроби.'),{code:'BAD_EXAM_STATE'});
  if(reply?.examProtocol!==1||String(reply.userId)!==String(s.user.id)||!Number.isFinite(reply.serverNow)||!Number.isSafeInteger(d?.revision)||d.revision<0||v&&(!v.test||v.test.mode!=='exam'||!Array.isArray(v.test.questions)||!v.test.questions.length||!v.submissionId||!Number.isSafeInteger(v.fence)||!Number.isFinite(v.startedAt)||!Number.isFinite(v.deadline)||v.deadline<=v.startedAt||!['active','finishing','completed'].includes(v.status)))throw Object.assign(Error('Некоректна відповідь сервера іспиту.'),{code:'BAD_EXAM_STATE'});
  if(reply.examPauseProtocol!=null&&(reply.examPauseProtocol!==1||v&&v.status!=='completed'&&(
   !Number.isSafeInteger(v.baseDeadline)||v.baseDeadline<=v.startedAt||!Number.isSafeInteger(v.pausedDurationMs)||v.pausedDurationMs<0
   ||v.deadline!==v.baseDeadline+v.pausedDurationMs||!Number.isSafeInteger(v.pauseRevision)||v.pauseRevision<0
   ||!Number.isSafeInteger(v.pausedAt)||v.pausedAt<0||v.pausedAt&&(v.pausedAt<v.startedAt||v.pausedAt>=v.deadline||!v.pauseId)
  )))throw Object.assign(Error('Сервер не підтвердив стан паузи іспиту.'),{code:'BAD_EXAM_STATE'});
  if(reply.completion){
   // Older servers leave the document at finishing after an automatic timeout,
   // even though the authoritative result is already committed.
   if(!v||!['finishing','completed'].includes(v.status)||!v.answers||typeof v.answers!=='object'||Array.isArray(v.answers))throw Object.assign(Error('Сервер не підтвердив завершення цієї спроби.'),{code:'BAD_EXAM_STATE'});
   validateResult(reply.completion.result,s.user.id,v.test.id);
  }
  return reply;
 }
 function compactView(path,body,s){
  const r=account().run;
  if(!r||r.examProtocol!==1||String(r.userId)!==String(s.user.id)||r.ownerId!==deviceId()||r.locked
    ||r.test?.mode!=='exam'||!Array.isArray(r.test.questions)||!r.test.questions.length||r.test.questions.length>200
    ||!Number.isSafeInteger(r.revision)||r.revision<1||!Number.isSafeInteger(r.fence))return null;
  if(path!=='/api/exam-session'&&(path!=='/api/exam-session/save'||body.expectedRevision!==r.revision
    ||body.submissionId!==r.submissionId||body.fence!==r.fence||body.deviceId!==deviceId()))return null;
  return {test:r.test,submissionId:r.submissionId,revision:r.revision,fence:r.fence,ownerId:r.ownerId,startedAt:r.startedAt,deadline:r.deadline,pauseRevision:r.pauseRevision||0};
 }
 function expandReply(reply,view,path,body){
  const d=reply?.document,v=d?.value;
  if(!d||!Object.hasOwn(d,'questionsOmitted'))return reply;
  const read=path==='/api/exam-session';
  if(!view||reply.examSyncProtocol!==1||d.questionsOmitted!==true||d.unchanged!==read||reply.completion
    ||v?.status!=='active'||String(v.test?.id)!==String(view.test.id)||v.submissionId!==view.submissionId
    ||v.ownerId!==view.ownerId||v.fence!==view.fence||v.startedAt!==view.startedAt||v.deadline!==view.deadline||(v.pauseRevision||0)!==view.pauseRevision
    ||!v.answers||typeof v.answers!=='object'||Array.isArray(v.answers)||!Number.isInteger(v.index)||v.index<0||v.index>=view.test.questions.length
    ||!Number.isInteger(v.exitCount)||v.exitCount<0
    ||d.revision!==(read?view.revision:body.expectedRevision+1)
    ||!read&&(v.lastRequest!==body.requestId||v.lastDevice!==body.deviceId))
    throw Object.assign(Error('Потрібна повна відповідь сервера іспиту.'),{code:'BAD_EXAM_COMPACT'});
  return {...reply,document:{...d,value:{...v,test:view.test}}};
 }
 function validateCheckpointReply(reply,body,run){
  const {value,revision,checkpointAccepted}=reply.document;
  if(reply.completion)return;
  const sameAttempt=value?.submissionId===body.submissionId&&String(value?.test?.id)===body.testId;
  // A pause can reject a checkpoint while returning a fresh document.
  if(checkpointAccepted===false){
   const pauseChanged=value?.pausedAt||(value?.pauseRevision??0)!==(body.pauseRevision??0);
   if(sameAttempt&&pauseChanged&&revision>=body.expectedRevision&&value.fence===body.fence&&value.ownerId===body.deviceId)return;
   throw Object.assign(Error('Сервер не підтвердив стан паузи іспиту.'),{code:'BAD_EXAM_RESPONSE'});
  }
  const release=body.action==='release';
  const expectedOwner=release?'':body.deviceId;
  const expectedFence=body.fence+(release?1:0);
  const sent=body.checkpoint;
  // Deadline processing may have added one finishing revision after the
  // committed save, even if the result write did not complete.
  const confirmedRevision=sameAttempt&&(value.status==='active'&&revision===body.expectedRevision+1
    ||body.action==='save'&&value.status==='finishing'&&revision===body.expectedRevision+2);
  if(!confirmedRevision
     ||value.lastRequest!==body.requestId||value.lastDevice!==body.deviceId
     ||value.ownerId!==expectedOwner||value.fence!==expectedFence
     ||!value.answers||typeof value.answers!=='object'||Array.isArray(value.answers)
     ||value.index!==sent.index||!Number.isInteger(value.exitCount)
     ||value.exitCount<Math.min(sent.exitCount,10000)
     ||!sameAnswers(run.test,sent.answers,value.answers)){
   throw Object.assign(Error('Сервер не підтвердив збереження цих відповідей. Запит залишено для повтору.'),{code:'BAD_EXAM_RESPONSE'});
  }
 }
 function elapsed(r=account().run){
  if(r?.examProtocol===1){
   if(anchor?.id===r.submissionId&&anchor.token===session()?.token){const estimate=anchor.server+Math.max(0,now()-anchor.local);return Math.max(0,(r.pausedAt?Math.min(estimate,r.pausedAt):estimate)-r.startedAt)/1000;}
   return r.pausedAt?Math.max(0,(r.pausedAt-r.startedAt)/1000):Math.max(0,r.lastElapsed||0);
  }
  return Math.max(0,(now()-(r?.startedUptime||0))/1000);
 }
 // Only a lower bound on server time may trigger automatic submission. The
 // conservative display bound can reach zero during a slow request before the
 // actual deadline, in which case sync lets the server decide whether to end.
 function expired(r=account().run){
  return !!(r?.examProtocol===1&&!r.pausedAt&&anchor?.id===r.submissionId&&anchor.token===session()?.token&&anchor.lower+Math.max(0,now()-anchor.local)>=r.deadline);
 }
 function owned(r=account().run){return r?.examProtocol===1&&!r.locked&&r.ownerId===deviceId()&&readyToken===session()?.token;}
 function editable(r=account().run){return owned(r)&&!r.pausedAt&&!r.finishRequested&&!r.releaseRequested;}
 function status(){
  const {run:r,examRequest}=account();
  const awaitingReply=Boolean(examRequest&&r&&examRequest.submissionId===r.submissionId&&examRequest.fence===r.fence);
  const pending=r?.examProtocol===1&&(awaitingReply||encode(checkpoint(r))!==r.acknowledged||!!r.pausedAt&&r.frozenPauseId!==r.pauseId);
  return {busy,error,owned:owned(r),paused:!!r?.pausedAt,releasing:!!r?.releaseRequested,pending,ready:readyToken===session()?.token};
 }
 async function accept(reply,s,a,replace=false){
  validate(reply,s);if(!current(s))return false;
  const v=reply.document.value,old=a.run;
  // A training may have opened while the exam request was in flight.
  if(old?.test?.mode==='training')return false;
  if(v&&old?.submissionId===v.submissionId&&String(old.test.id)!==String(v.test.id))throw Object.assign(Error('Сервер повернув інший тест для цієї спроби.'),{code:'BAD_EXAM_STATE'});
  readyToken=s.token;
  // The runner already owns the complete attempt. This obsolete second copy
  // was never read and doubled the initial private question-object writes.
  delete a.examAvailable;
  if(reply.completion){
   if(old&&old.submissionId!==v.submissionId)return false;
   const result=reply.completion.result;
   const confirmation={submissionId:v.submissionId,resultId:String(result.id),gradingRevision:result.gradingRevision??0};
   const prior=a.examCompletion;
   if(!old&&prior?.submissionId===confirmation.submissionId
      &&prior.resultId===confirmation.resultId&&prior.gradingRevision===confirmation.gradingRevision){
    if(localSaved!==localSaves)await persistLocal();
    return true;
   }
   if(old){
    const final=old.finishCheckpoint||checkpoint(old);
    if((old.finishCheckpoint||encode(checkpoint(old))!==old.acknowledged)&&!sameAnswers(old.test,final.answers,v.answers)){
     const resultId=confirmation.resultId;
     a.examBackups=[{reason:'completion-mismatch',resultId,testId:String(old.test.id),submissionId:old.submissionId,...copy(final),acceptedAnswers:copy(v.answers),...backupContext(old.test,final.answers,v.answers)},
      ...(a.examBackups||[]).filter(b=>b.reason!=='completion-mismatch'||b.resultId!==resultId||b.submissionId!==old.submissionId)].slice(0,5);
     // The authoritative result cannot prove acceptance of newer local edits.
     // Persist their separate copy before clearing the durable finish request.
     await persistLocal();if(!current(s))return false;
    }
   }
   a.run=null;delete a.examRequest;await completed(reply.completion,s,a);
   a.examCompletion=confirmation;
   anchor=null;await persistLocal();return true;
  }
  if(!v){
   if(reply.attemptDeleted===true&&old?.examProtocol===1&&String(old.test.id)===String(reply.deletedTestId)){
    a.examBackups??=[];a.examBackups.unshift({submissionId:old.submissionId,testId:old.test.id,...checkpoint(old)});a.examBackups=a.examBackups.slice(0,5);
    a.run=null;delete a.examRequest;await persistLocal();changed();
   }
   return true;
  }
  const received=now(),sent=requestTimes.get(reply)??received;
  // The send time gives a conservative bound when the response is delayed.
  // A later clock sample must never move this attempt's timer backwards.
  const sameAnchor=anchor?.id===v.submissionId&&anchor.token===s.token;
  const previous=sameAnchor?anchor.server+Math.max(0,received-anchor.local):0;
  const lower=sameAnchor?anchor.lower+Math.max(0,received-anchor.local):0;
  anchor={id:v.submissionId,token:s.token,server:Math.max(previous,reply.serverNow+Math.max(0,received-sent)),lower:Math.max(lower,reply.serverNow),local:received};
  const same=old?.submissionId===v.submissionId;
  const mine=v.ownerId===deviceId();
  if(replace||!old||!same||!mine||old.locked){
   if(old?.examProtocol===1&&encode(checkpoint(old))!==old.acknowledged&&(!same||!mine)){
    a.examBackups??=[];a.examBackups.unshift({submissionId:old.submissionId,...checkpoint(old)});a.examBackups=a.examBackups.slice(0,5);
   }
   a.run={...copy(v),examProtocol:1,userId:String(s.user.id),revision:reply.document.revision,acknowledged:encode(checkpoint(v)),locked:!mine,lastElapsed:Math.max(0,(anchor.server-v.startedAt)/1000)};
  }else{
   old.revision=reply.document.revision;old.fence=v.fence;
   for(const name of ['baseDeadline','deadline','pausedAt','pausedDurationMs','pauseId','pauseRevision','frozenPauseId','examGroupId']){if(Object.hasOwn(v,name))old[name]=v[name];}
  }
  const r=a.run;
  if(r.pausedAt||reply.document.checkpointAccepted===false){
   delete r.finishRequested;delete r.finishCheckpoint;delete r.finishRequestId;delete r.releaseRequested;finishSaves.delete(r);
  }
  if(r.pausedAt){
   if(r.pauseSnapshotId!==r.pauseId){r.pauseSnapshot=checkpoint(r);r.pauseSnapshotId=r.pauseId;}
  }else{delete r.pauseSnapshot;delete r.pauseSnapshotId;}
  changed();
  if(!(reply.document.questionsOmitted===true&&reply.document.unchanged===true&&same&&mine&&!replace&&localSaved===localSaves))await persistLocal();return true;
 }
 async function request(path,body,s){
  const run=account().run;
  const view=compactView(path,body,s);
  const compact=view?{...body,examSyncProtocol:1,knownTestId:String(view.test.id),knownSubmissionId:view.submissionId,
    knownRevision:view.revision,knownFence:view.fence,knownDeviceId:deviceId(),knownPauseRevision:view.pauseRevision}:null;
  let full=false;
  for(let attempt=0;;attempt++){
   if(!current(s))throw Object.assign(Error('Обліковий запис змінено.'),{code:'SESSION_CHANGED'});
   const sent=now(),raw=await rpc(path==='/api/exam-session'?'GET':'POST',path,{...(compact&&!full?compact:body),examPauseProtocol:1},s.token);
   try{
    const reply=validate(expandReply(raw,compact&&!full?view:null,path,body),s);
    if(reply.completion&&(body.submissionId&&reply.document.value.submissionId!==body.submissionId
      ||body.testId&&String(reply.document.value.test.id)!==String(body.testId)))
     throw Object.assign(Error('Підтвердження сервера належить іншій спробі.'),{code:'BAD_EXAM_STATE'});
    if(body.action==='save'||body.action==='finish'||body.action==='release')validateCheckpointReply(reply,body,run);
    requestTimes.set(reply,sent);return reply;
   }
   catch(x){
    // Retry this same stable request once without the optional short response.
    if(x.code==='BAD_EXAM_COMPACT'){if(!full){full=true;continue;}x.code='BAD_EXAM_STATE';throw x;}
    // A Google redirect can return a successful health response instead of the
    // API envelope. Keep validation strict and replay the exact request body.
    if(x.code!=='BAD_EXAM_RESPONSE'||attempt>=2)throw x;
    await pause(Math.round(2500*(1+random())));
   }
  }
 }
 function serial(work){
  const owner=session(),epoch=generation;
  const task=flight.catch(()=>{}).then(async()=>{
   if(epoch!==generation||!current(owner)||owner.user.role!=='cadet')return false;
   busy=true;error='';changed();
   try{return await work();}catch(x){if(!current(owner))return false;error=x.code==='NOT_FOUND'?'Для продовження іспиту потрібен оновлений сервер.':x.message;
    const r=account().run;if(['EXAM_TAKEN','EXAM_REPLACED'].includes(x.code)&&r?.examProtocol===1)r.locked=true;
    if(x.code==='RESULT_DELETED'&&r?.examProtocol===1){
     const a=account();a.examBackups??=[];a.examBackups.unshift({submissionId:r.submissionId,testId:r.test.id,...checkpoint(r)});a.examBackups=a.examBackups.slice(0,5);a.run=null;delete a.examRequest;a.examAvailable=null;await persistLocal();
    }
    changed();throw x;
   }finally{if(epoch===generation){busy=false;changed();}}
  });flight=task;return task;
 }
 async function discoverWork(){
  const s=session(),a=account(),r=a.run;
  if(r?.test?.mode==='training')return false;
  const reply=await request('/api/exam-session',r?.examProtocol===1?{knownTestId:String(r.test.id),knownSubmissionId:r.submissionId}:{},s);
  if(!current(s))return false;
  const accepted=await accept(reply,s,a);
  if(current(s)&&a.run?.pausedAt&&owned(a.run)&&a.run.frozenPauseId!==a.run.pauseId)return writeWork('save');
  return accepted;
 }
 function discover(){return serial(discoverWork);}
 function start(testId,legacy=null){return serial(async()=>{
  const s=session(),a=account();
  if(a.run?.test?.mode==='training')throw Object.assign(Error('Спочатку завершіть відкрите тренування.'),{code:'TRAINING_IN_PROGRESS'});
  const reply=await request('/api/exam-session/start',{testId,deviceId:deviceId(),requestId:uuid(),...(legacy?{legacy:{...checkpoint(legacy),lastElapsed:legacy.lastElapsed||0,submissionId:legacy.submissionId}}:{})},s);
  if(!current(s))return false;
  return accept(reply,s,a,true);
 });}
 function claim(){return serial(async()=>{
  const s=session(),a=account();await discoverWork();if(!current(s)||a.run?.examProtocol!==1)return false;
  let r=a.run;
  if(owned(r)){
   if(a.examClaim?.requestId===r.claimId){delete a.examClaim;await persistLocal();return true;}
   await writeWork();r=a.run;if(!r)return true;
   if(r.examProtocol!==1)return false;
  }
  a.examClaim??={submissionId:r.submissionId,deviceId:deviceId(),fence:r.fence,requestId:uuid()};
  if(a.examClaim.submissionId!==r.submissionId||a.examClaim.fence!==r.fence)a.examClaim={submissionId:r.submissionId,deviceId:deviceId(),fence:r.fence,requestId:uuid()};
  await persistLocal();
  if(!current(s)||a.run!==r)return false;
  const reply=await request('/api/exam-session/claim',a.examClaim,s);
  if(!current(s))return false;
  delete a.examClaim;return accept(reply,s,a,true);
 });}
 async function writeWork(action='save',pauseRetries=0){
  const s=session(),a=account(),r=a.run;if(!r||r.examProtocol!==1)return true;
  if(!owned(r)){await discoverWork();if(!owned()||account().run?.submissionId!==r.submissionId)throw Object.assign(Error('Продовжіть іспит на цьому ПК, щоб зберігати відповіді.'),{code:'EXAM_TAKEN'});}
  if(r.pausedAt&&r.frozenPauseId===r.pauseId&&!a.examRequest)return discoverWork();
  if(r.pausedAt)action='save';
  if(action==='save'&&r.releaseRequested)action='release';
  if(action==='save'&&r.finishRequested)action='finish';
  if(action==='save'&&expired(r))action='finish';
  if(action==='finish'){await saveFinishIntent(r);if(!current(s)||account().run!==r)return false;changed();}
  const value=action==='finish'?copy(r.finishCheckpoint):r.pausedAt?copy(r.pauseSnapshot||checkpoint(r)):checkpoint(r),raw=encode(value);
  let pending=a.examRequest;
  if(pending&&(pending.submissionId!==r.submissionId||pending.fence!==r.fence)){delete a.examRequest;pending=null;}
  if(!pending&&action==='save'&&!r.pausedAt&&raw===r.acknowledged&&elapsed(r)<(r.deadline-r.startedAt)/1000){await discoverWork();return true;}
  if(!pending){pending={action,submissionId:r.submissionId,deviceId:deviceId(),fence:r.fence,expectedRevision:r.revision,requestId:action==='finish'?r.finishRequestId:uuid(),checkpoint:value,pauseRevision:r.pauseRevision||0,...(r.pausedAt?{pauseCheckpoint:true}:{})};a.examRequest=pending;await persistLocal();}
  else if(localSaved!==localSaves)await persistLocal();
  const reply=await request('/api/exam-session/'+pending.action,{...pending,testId:String(r.test.id)},s);
  if(!current(s))return false;
  if(reply.completion)return accept(reply,s,a);
  if(account().run!==r)return false;
  if(reply.document.checkpointAccepted===false){
   delete a.examRequest;await accept(reply,s,a);
   if(pauseRetries<3&&account().run===r&&owned(r)&&(!r.pausedAt||r.frozenPauseId!==r.pauseId))return writeWork('save',pauseRetries+1);
   return true;
  }
  r.acknowledged=encode(pending.checkpoint);r.revision=reply.document.revision;delete a.examRequest;
  const release=pending.action==='release';await accept(reply,s,a,release);
  if(pending.action!==action||action==='save'&&encode(checkpoint(r))!==r.acknowledged){if(!release)return writeWork(action);}
  return true;
 }
 const sync=()=>serial(async()=>{const r=account().run;if(r?.examProtocol===1&&owned(r))return writeWork();return discoverWork();});
 async function background(){
  const r=account().run;
  if(r?.test?.mode==='training')return false;
  // Flush recent answers promptly near the fixed server deadline.
  const urgent=r?.examProtocol===1&&!r.pausedAt&&status().pending&&!failures&&(r.deadline-r.startedAt)-elapsed(r)*1000<=30000;
  if(busy||backgroundFlight||now()<nextSyncAt&&!urgent)return false;
  const epoch=generation;
  const interval=r?.examProtocol===1?(r.pausedAt?10000:r.finishRequested||r.releaseRequested?5000:status().pending?60000:30000):60000;
  nextSyncAt=now()+interval*(1+random()*.3);
  const task=sync().then(value=>{if(epoch===generation){failures=0;retryState=null;}return value;}).catch(x=>{
   if(epoch===generation){failures++;retryState=nextDeliveryRetry(retryState,x.code);nextSyncAt=now()+examRetryDelay(retryState.attempt,x.code,random);}
   throw x;
  }).finally(()=>{if(backgroundFlight===task)backgroundFlight=null;});
  backgroundFlight=task;return task;
 }
 function finish(){
  const s=session(),a=account(),r=a.run;
  if(r?.pausedAt)return Promise.reject(Object.assign(Error('Іспит призупинено інструктором. Дочекайтеся відновлення.'),{code:'EXAM_PAUSED'}));
  if(!owned(r))return Promise.reject(Object.assign(Error('Спочатку продовжіть іспит на цьому ПК.'),{code:'EXAM_TAKEN'}));
  if(finishFlight?.token===s.token&&finishFlight.submissionId===r.submissionId)return finishFlight.promise;
  const saved=saveFinishIntent(r);nextSyncAt=0;changed();
  const task=serial(async()=>{
   await saved;
   // An earlier autosave may have promoted itself to this exact finish.
   if(a.run===null)return true;
   if(a.run!==r||!owned(r))throw Object.assign(Error('Спробу вже продовжили на іншому ПК.'),{code:'EXAM_TAKEN'});
   return writeWork('finish');
  });
  const pending={token:s.token,submissionId:r.submissionId,promise:null};
  pending.promise=Promise.all([saved,task]).then(([,result])=>result).finally(()=>{if(finishFlight===pending)finishFlight=null;});
  finishFlight=pending;return pending.promise;
 }
 function release(){
  const s=session(),r=s&&account().run;
  // Freeze immediately, including the time spent waiting behind an earlier save.
  if(r?.examProtocol===1){r.releaseRequested=true;changed();}
  return serial(()=>writeWork('release')).catch(x=>{if(current(s)&&account().run===r&&account().examRequest?.action!=='release'){delete r.releaseRequested;changed();}throw x;});
 }
 function reset(){generation++;flight=Promise.resolve();busy=false;readyToken='';anchor=null;error='';backgroundFlight=null;nextSyncAt=0;failures=0;retryState=null;finishFlight=null;finishSaves=new WeakMap();localSaves=0;localSaved=0;}
 return {status,owned,editable,elapsed,expired,start,claim,discover,sync,background,finish,release,reset};
}
