import assert from 'node:assert/strict';
import fs from 'node:fs';
import {buildWordStatement} from '../web/word-statement.js';
import {createExamSession} from '../web/exam-session.js';
process.env.LITAKOVA_SERVER_SOURCE=new URL('../Code.gs',import.meta.url).pathname;
const {api,context,credential,instructorToken,regressionTest,regressionBody}=await import('./fixtures/server_model.mjs');
const checks=[];function check(name,fn){fn();checks.push(name);console.log('PASS '+name);}
const group=api('POST','/api/instructor/groups',instructorToken,{name:'Умовна група реквізитів'}).group;
const make=username=>api('POST','/api/register','',{fullName:'Однакове Умовне ПІБ',username,groupId:group.id,...credential('military-fixture-only')});
const a=make('military-cadet-a'),b=make('military-cadet-b'),url=id=>'/api/instructor/cadets/'+id,write=(id,body,token=instructorToken)=>api('POST',url(id)+'/military',token,body);
const body=(militaryUnit,militaryRank,expectedRevision,requestId)=>({militaryUnit,militaryRank,expectedRevision,requestId});
check('Existing cadet reads and a blank card do not create optional metadata storage',()=>{
 assert.equal(context.cadetMilitarySheet_(false),null);const card=api('GET',url(a.user.id),instructorToken,{includeMaterials:false});assert.equal(card.militaryProfileProtocol,1);assert.equal(card.cadet.militaryUnit,'');assert.equal(card.cadet.militaryRank,'');assert.equal(card.cadet.militaryRevision,0);assert.equal(context.cadetMilitarySheet_(false),null);
});
check('Only instructors can change a cadet military profile; instructor IDs are rejected',()=>{
 for(const token of ['',a.token,b.token])assert.throws(()=>write(a.user.id,body('0012','солдат',0,'blocked-military-req'),token),e=>['SESSION_EXPIRED','FORBIDDEN'].includes(e.code));
 const teacher=api('GET','/api/workspace',instructorToken).user;assert.throws(()=>write(teacher.id,body('0012','солдат',0,'instructor-military-req')),e=>e.code==='NOT_FOUND');
});
let first;
check('One explicit save preserves leading zeroes and is visible from a fresh card by stable cadet ID',()=>{
 first=write(a.user.id,body('0012','старший солдат',0,'first-military-req'));
 assert.equal(first.saved,true);assert.equal(first.cadet.militaryUnit,'0012');assert.equal(first.cadet.militaryRank,'старший солдат');assert.equal(first.cadet.militaryRevision,1);
 const card=api('GET',url(a.user.id),instructorToken,{includeMaterials:false});assert.equal(card.cadet.militaryUnit,'0012');assert.equal(api('GET',url(b.user.id),instructorToken,{includeMaterials:false}).cadet.militaryUnit,'');assert.ok(!('passwordHash' in card.cadet));assert.equal(context.dataRows_('cadetMilitary').filter(r=>String(r[0])===String(a.user.id)).length,1);
});
check('Retry after a lost acknowledgement neither duplicates records nor repeats the audit event',()=>{
 const audits=context.dataRows_('audit').filter(r=>String(r[3])==='CADET_MILITARY_UPDATE').length;
 const r=write(a.user.id,body('0012','старший солдат',0,'first-military-req'));assert.equal(r.changed,false);assert.equal(r.cadet.militaryRevision,1);assert.equal(context.dataRows_('cadetMilitary').filter(r=>String(r[0])===String(a.user.id)).length,1);assert.equal(context.dataRows_('audit').filter(r=>String(r[3])==='CADET_MILITARY_UPDATE').length,audits);
 assert.throws(()=>write(a.user.id,body('0013','старший солдат',1,'first-military-req')),e=>e.code==='CADET_MILITARY_CONFLICT');
});
check('An older instructor edit cannot overwrite a newer revision',()=>{
 const saved=write(a.user.id,body('А0000','сержант',1,'second-military-req'));assert.equal(saved.cadet.militaryRevision,2);
 assert.throws(()=>write(a.user.id,body('Б0000','старший солдат',1,'stale-military-req')),e=>e.code==='CADET_MILITARY_CHANGED');assert.equal(api('GET',url(a.user.id),instructorToken,{includeMaterials:false}).cadet.militaryUnit,'А0000');
});
check('A delayed original request cannot roll back newer data',()=>{
 assert.throws(()=>write(a.user.id,body('0012','старший солдат',0,'first-military-req')),e=>e.code==='CADET_MILITARY_CHANGED');
});
check('Invalid types, oversized fields, controls and revisions never replace a saved record',()=>{
 for(const patch of [{militaryUnit:'a'.repeat(31)},{militaryRank:'a'.repeat(41)},{militaryRank:'солдат\u0000'},{militaryUnit:1234},{expectedRevision:-1},{expectedRevision:2.5},{requestId:'x'}])assert.throws(()=>write(a.user.id,{...body('А0000','сержант',2,'invalid-military-req'),...patch}),e=>e.code==='INVALID_CADET_MILITARY');
 assert.equal(api('GET',url(a.user.id),instructorToken,{includeMaterials:false}).cadet.militaryRevision,2);
});
check('Formula-shaped input stays a JSON string and blank fields can be explicitly cleared',()=>{
 write(b.user.id,body('=1+1','<умовне звання>',0,'formula-military-req'));const row=context.dataRows_('cadetMilitary').find(r=>String(r[0])===String(b.user.id));assert.ok(String(row[1]).startsWith('{'));assert.equal(JSON.parse(row[1]).militaryUnit,'=1+1');
 const cleared=write(b.user.id,body('','',1,'clear-military-req'));assert.equal(cleared.cadet.militaryUnit,'');assert.equal(cleared.cadet.militaryRank,'');assert.equal(cleared.cadet.militaryRevision,2);
});
const test=regressionTest('Умовний іспит реквізитів',4);
api('POST','/api/results',a.token,regressionBody(test,'military-test-result'));
check('A Word export receives the saved unit and rank through its existing single filtered report',()=>{
 let reads=0,report;const original=context.cadetMilitaryIndex_;context.cadetMilitaryIndex_=(...args)=>{reads++;return original(...args);};try{report=api('GET','/api/instructor/reports/results',instructorToken,{groupId:group.id,testId:test.id,query:''});}finally{context.cadetMilitaryIndex_=original;}assert.equal(reads,1);const teacher=api('GET','/api/workspace',instructorToken).user;
 const model=buildWordStatement(report,{instructor:teacher,groupId:group.id,testId:test.id,scope:'roster',kind:'exam',date:'2026-12-01'});const row=model.rows.find(r=>r.userId===String(a.user.id));assert.equal(row.unit,'А0000');assert.equal(row.rank,'сержант');assert.equal(model.rows.find(r=>r.userId===String(b.user.id)).unit,'');
});
check('The cadet exam, training and workspace paths never read instructor military metadata',()=>{
 const previous=context.cadetMilitarySheet_;context.cadetMilitarySheet_=()=>{throw Error('Cadet critical path read optional profile');};
 try{const own=api('GET','/api/workspace',a.token);assert.equal(own.user.role,'cadet');assert.ok(!('militaryUnit' in own.user));const next=regressionTest('Умовне тренування без профілю');api('POST','/api/results',b.token,regressionBody(next,'military-profile-free-result'));assert.equal(api('GET','/api/my-results',b.token).results.length>0,true);}finally{context.cadetMilitarySheet_=previous;}
});
check('An unrelated damaged metadata row cannot block another cadet card',()=>{
 const sheet=context.sheet_('cadetMilitary');sheet.appendRow(['unrelated','{bad-json',1,'','','']);assert.equal(api('GET',url(a.user.id),instructorToken,{includeMaterials:false}).cadet.militaryUnit,'А0000');sheet.deleteRow(sheet.getLastRow());
});
check('Group transfer preserves unit and rank without touching credentials, results or session validity',()=>{
 const target=api('POST','/api/instructor/groups',instructorToken,{name:'Умовна наступна група реквізитів'}).group;api('POST','/api/instructor/users/'+a.user.id+'/group',instructorToken,{groupId:target.id,expectedGroupName:group.name});const card=api('GET',url(a.user.id),instructorToken,{includeMaterials:false});assert.equal(card.cadet.militaryUnit,'А0000');assert.equal(card.cadet.militaryRank,'сержант');assert.equal(card.cadet.groupName,target.name);assert.ok(card.results.some(r=>r.testId===test.id));assert.equal(api('GET','/api/workspace',a.token).user.role,'cadet');
 const report=api('GET','/api/instructor/reports/results',instructorToken,{groupId:group.id,testId:test.id,query:''}),teacher=api('GET','/api/workspace',instructorToken).user;const statement=buildWordStatement(report,{instructor:teacher,groupId:group.id,testId:test.id,scope:'roster',kind:'exam',date:'2026-12-01'}),historical=statement.rows.find(r=>r.userId===String(a.user.id));assert.equal(historical.historical,true);assert.equal(historical.unit,'А0000');assert.equal(historical.rank,'сержант');
});
await (async()=>{
 const name='Updating military details during an active exam preserves its deadline, answers and valid session';
 const exam=api('POST','/api/instructor/tests',instructorToken,{title:'Умовний іспит незмінного таймера',mode:'exam',durationMinutes:60,published:true,questions:[{text:'Оберіть варіант',answers:[{text:'Перший',isCorrect:true},{text:'Другий',isCorrect:false}]}]}).test;
 const account={run:null,results:[]},completed=[],device=crypto.randomUUID(),controller=createExamSession({session:()=>b,account:()=>account,deviceId:()=>device,now:()=>1000,persist:async()=>{},completed:async r=>completed.push(r),rpc:async(method,path,body,token)=>api(method,path,token,body)});
 const original=context.cadetMilitarySheet_;
 try{
  context.cadetMilitarySheet_=()=>{throw Error('Exam start read metadata');};await controller.start(exam.id);const deadline=account.run.deadline;
  account.run.answers[exam.questions[0].id]=exam.questions[0].answers[0].id;
  const known=api('GET','/api/workspace',b.token).revisions;context.cadetMilitarySheet_=original;write(b.user.id,body('0007','солдат',2,'active-exam-military-req'));
  context.cadetMilitarySheet_=()=>{throw Error('Exam finish read metadata');};assert.deepEqual(Object.keys(api('GET','/api/workspace',b.token,{known}).changes),[]);assert.equal(account.run.deadline,deadline);assert.equal(account.run.answers[exam.questions[0].id],exam.questions[0].answers[0].id);await controller.finish();assert.equal(completed.length,1);assert.equal(completed[0].result.score,100);
 }finally{context.cadetMilitarySheet_=original;}
 checks.push(name);console.log('PASS '+name);
})();
check('Deleting a cadet clears only that cadet military record',()=>{
 api('DELETE','/api/instructor/users/'+a.user.id,instructorToken,{confirmUserId:String(a.user.id)});assert.equal(context.dataRows_('cadetMilitary').filter(r=>String(r[0])===String(a.user.id)).length,0);assert.equal(context.dataRows_('cadetMilitary').filter(r=>String(r[0])===String(b.user.id)).length,1);
});
check('New intake cleanup clears optional metadata for the departing cohort',()=>{
 const preview=api('GET','/api/instructor/intake',instructorToken);let job=api('POST','/api/instructor/intake/start',instructorToken,{requestId:crypto.randomUUID(),previewToken:preview.previewToken,confirmation:'НОВИЙ НАБІР'}).intake,steps=0;
 while(job.state!=='completed'){assert.ok(++steps<200);job=api('POST','/api/instructor/intake/continue',instructorToken,{jobId:job.id}).intake;}assert.equal(context.dataRows_('cadetMilitary').length,0);
});
fs.writeFileSync(new URL('../verification/cadet-military.json',import.meta.url),JSON.stringify({status:'passed',passed:checks.length,checks,productionRequests:0,metadataStorageLazy:true,cadetPathsDoNotReadMetadata:true},null,2));
