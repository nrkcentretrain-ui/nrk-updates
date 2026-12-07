import assert from 'node:assert/strict';
import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import {buildWordStatement,wordSummaryLines,wordStatementBytes,wordStatementFilename} from '../web/word-statement.js';
import {diagnosticSnapshot} from '../web/diagnostics.js';

const checks=[],root=new URL('../verification/',import.meta.url);fs.mkdirSync(root,{recursive:true});
function check(name,fn){fn();checks.push(name);console.log('PASS '+name);}
const options={instructor:{id:'teacher',role:'instructor'},groupId:'g1',testId:'exam',scope:'roster',kind:'exam',date:'2026-12-01',passingPercent:75};
function fixture(points){
 const cadets=points.map((_,i)=>({id:'u'+i,role:'cadet',fullName:'Умовний Курсант '+String(i+1).padStart(3,'0'),groupName:'Навчальна група'}));
 return {reportProtocol:1,userId:'teacher',generatedAt:'2026-12-01T09:00:00Z',groups:[{id:'g1',name:'Навчальна група'}],tests:[{id:'exam',title:'Умовний іспит 50 питань'}],cadets,results:points.map((correct,i)=>({id:'r'+i,userId:'u'+i,userName:cadets[i].fullName,groupName:'Навчальна група',testId:'exam',total:50,choiceTotal:50,correct,earnedPoints:correct,maxPoints:50,score:correct*2,passed:correct>=38,completedAt:'2026-12-01T08:00:00Z',gradingStatus:'graded'}))};
}
const twenty=fixture([47,43,42,38,34,45,43,45,42,45,42,41,38,33,46,38,33,48,39,27]),full=buildWordStatement(twenty,options);
check('Twenty exam scores produce 16 pass, 4 fail, 80% success and 40.45/50 (80.9%) mean',()=>{
 assert.equal(full.summary.listed,20);assert.equal(full.summary.finished,20);assert.equal(full.summary.missing,0);
 assert.equal(full.summary.passed,16);assert.equal(full.summary.failed,4);assert.equal(full.summary.success,80);
 assert.equal(full.summary.averagePoints,40.45);assert.equal(full.summary.averagePercent,80.9);assert.equal(full.summary.highest.earned,48);assert.equal(full.summary.lowest.earned,27);
 assert.ok(wordSummaryLines(full).some(x=>x.includes('40,45 із 50 (80,9 %)')));
});
const retake=buildWordStatement(fixture([31,30,39,38]),{...options,kind:'retake',scope:'results',documentNo:'2'});
check('Four retakes have their own 2/2 count, 50% success and 34.5/50 (69%) mean',()=>{
 assert.equal(retake.summary.passed,2);assert.equal(retake.summary.failed,2);assert.equal(retake.summary.success,50);assert.equal(retake.summary.averagePoints,34.5);assert.equal(retake.summary.averagePercent,69);assert.equal(retake.summary.highest.earned,39);assert.equal(retake.summary.lowest.earned,30);
});
check('Pending reviews and missing results never become failed or absent',()=>{
 const data=fixture([38,30,40]);data.results.pop();Object.assign(data.results[1],{gradingStatus:'pending_review',score:null,passed:null});
 const model=buildWordStatement(data,options);assert.deepEqual([model.summary.listed,model.summary.finished,model.summary.missing,model.summary.graded,model.summary.pending,model.summary.failed,model.summary.success],[3,2,1,1,1,0,100]);assert.equal(model.summary.averagePoints,38);
 const subset=buildWordStatement(data,{...options,scope:'results'});assert.equal(subset.summary.listed,2);
});
check('An entirely ungraded or empty-result roster has no invented average or success',()=>{
 const data=fixture([0]);Object.assign(data.results[0],{gradingStatus:'pending_review',score:null,passed:null});let m=buildWordStatement(data,options);assert.equal(m.summary.success,null);assert.equal(m.summary.averagePoints,null);assert.equal(m.summary.failed,0);
 data.results=[];m=buildWordStatement(data,options);assert.equal(m.summary.missing,1);assert.equal(m.summary.failed,0);assert.throws(()=>buildWordStatement(data,{...options,scope:'results'}),/Немає збережених/);
});
check('Latest result for the selected exact test wins, including historical group members',()=>{
 const data=fixture([40]);data.results.unshift({...data.results[0],id:'older',correct:10,earnedPoints:10,score:20,passed:false,completedAt:'2026-11-01T08:00:00Z'});
 data.results.push({...data.results[1],id:'historical',userId:'old-user',userName:'Умовний історичний курсант'});
 const m=buildWordStatement(data,options);assert.equal(m.summary.listed,2);assert.equal(m.summary.passed,2);assert.equal(m.rows.find(r=>r.userId==='u0').result.resultId,'r0');assert.equal(m.rows.filter(r=>r.historical).length,1);
 data.results.push({...data.results[0],testId:'other-retake'});assert.throws(()=>buildWordStatement(data,options),/іншої групи або тесту/);
});
check('Weighted and written-only scores use stored points; unequal maxima have only a percentage average',()=>{
 const data=fixture([40,38]);Object.assign(data.results[0],{total:2,choiceTotal:1,correct:1,maxPoints:5,earnedPoints:4});Object.assign(data.results[1],{total:1,choiceTotal:0,correct:0,maxPoints:10,earnedPoints:10,score:100});
 const m=buildWordStatement(data,options);assert.equal(m.summary.averagePoints,null);assert.equal(m.summary.averagePercent,90);assert.equal(m.mixedQuestions,true);assert.equal(m.rows[1].result.wrong,0);
});
check('Mismatched percentages, pass threshold, ownership and malformed dates stop an incorrect official export',()=>{
 const data=fixture([31]);data.results[0].correct=47;data.results[0].earnedPoints=47;assert.throws(()=>buildWordStatement(data,options),/Відсоток/);
 assert.throws(()=>buildWordStatement(fixture([38]),{...options,passingPercent:80}),/поріг/);
 assert.throws(()=>buildWordStatement({...twenty,userId:'another'},options),/акаунта/);
 assert.throws(()=>buildWordStatement(twenty,{...options,instructor:{id:'teacher',role:'cadet'}}),/інструктору/);
 assert.throws(()=>buildWordStatement(twenty,{...options,date:'2026-02-30'}),/дат/);
});
check('Untrusted names and headings remain escaped Word text with no external links or embedded macros',()=>{
 const data=fixture([38]);data.cadets[0].fullName='<w:instrText>HYPERLINK external</w:instrText> & Умовний';
 const m=buildWordStatement(data,{...options,commission:'<script> & Комісія',chairName:'Ім’я <&>',documentNo:'<1>'}),bytes=wordStatementBytes(m);
 const raw=new TextDecoder().decode(bytes);assert.ok(raw.includes('&lt;script&gt;'));assert.ok(raw.includes('&lt;w:instrText&gt;'));assert.ok(!raw.includes('TargetMode="External"'));assert.ok(!raw.includes('<w:instrText>'));assert.ok(!raw.includes('vbaProject'));assert.doesNotMatch(wordStatementFilename({...m,group:'../../<bad>\\'}),/[<>:"/\\|?*]/);
});
check('Five hundred rows are bounded, deterministic and generated locally without mutating the snapshot',()=>{
 const data=fixture(Array.from({length:500},(_,i)=>i%51)),before=JSON.stringify(data),start=performance.now();
 const m=buildWordStatement(data,options),bytes=wordStatementBytes(m);assert.equal(m.rows.length,500);assert.ok(bytes.length<3*1024*1024);assert.deepEqual(wordStatementBytes(m),bytes);assert.equal(JSON.stringify(data),before);
 assert.ok(performance.now()-start<3000);const extra=fixture(Array.from({length:501},()=>40));assert.throws(()=>buildWordStatement(extra,options),/500/);
});
fs.writeFileSync(new URL('word-exam-20.docx',root),wordStatementBytes(full));fs.writeFileSync(new URL('word-retake-4.docx',root),wordStatementBytes(retake));
check('An independent Word reader verifies actual DOCX tables, summary text, layout and repeated headings',()=>{
 execFileSync('python3',[new URL('./word_statement_validate.py',import.meta.url).pathname,new URL('word-exam-20.docx',root).pathname,new URL('word-retake-4.docx',root).pathname],{stdio:'pipe'});
});
check('Manual diagnostics explicitly omit credentials, identities, questions, answers and raw errors',()=>{
 const canary='PRIVATE-CANARY-DO-NOT-EXPORT',input={version:'1.2.60',online:true,role:'cadet',updatedAt:Date.parse('2026-12-01T09:00:00Z'),storage:{enabled:true,migrationWarning:canary,key:canary},disk:{pending:true,error:canary},journal:{pending:1,error:canary},pending:[{failure:canary,answers:canary}],recoveries:[{userName:canary}],run:{examProtocol:1,pausedAt:123,answers:canary,token:canary},token:canary,userName:canary,url:canary},before=JSON.stringify(input);
 const report=diagnosticSnapshot(input),raw=JSON.stringify(report);assert.ok(!raw.includes(canary));assert.equal(JSON.stringify(input),before);assert.equal(report.exam.paused,true);assert.equal(report.delivery.failedResults,1);assert.equal(report.storage.saveError,true);assert.ok(raw.length<2000);
});
fs.writeFileSync(new URL('word-statement.json',root),JSON.stringify({status:'passed',passed:checks.length,checks,productionRequests:0,independentWordReader:true},null,2));
