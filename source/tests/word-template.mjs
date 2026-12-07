import assert from 'node:assert/strict';
import fs from 'node:fs';
import {readOfficeArchive} from '../web/office-import.js';
import {zipWordTemplate,templateSummaryLines,storeWordTemplate,restoreWordTemplate} from '../web/word-template.js';
const checks=[];async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
const bytes=new Uint8Array([0,255,1,128,254,0,12]),parts=[{name:'word/media/emblem.bin',data:bytes},{name:'word/document.xml',data:'<document>Умовна відомість</document>'}];
await check('Binary emblems and UTF-8 document parts round-trip through an independent bounded ZIP reader',async()=>{
 const zip=await readOfficeArchive(zipWordTemplate(parts));assert.deepEqual(zip.names(),parts.map(p=>p.name));assert.deepEqual(await zip.read(parts[0].name),bytes);assert.equal(new TextDecoder().decode(await zip.read(parts[1].name)),parts[1].data);
});
await check('Stored local templates round-trip, cap their size and reject invalid base64 metadata',async()=>{
 const a=zipWordTemplate(parts),stored=storeWordTemplate(a,'Приватний шаблон.docx');assert.deepEqual(restoreWordTemplate(stored),a);assert.throws(()=>restoreWordTemplate({...stored,protocol:2}),/Пошкоджено/);assert.throws(()=>restoreWordTemplate({...stored,base64:'bad!'}),/Пошкоджено/);assert.throws(()=>storeWordTemplate(new Uint8Array(4*1024*1024+1),'large.docx'),/завеликий/);
});
const row=(earned,passed)=>({earned,max:50,score:earned*2,passed});
const model={questionCount:50,summary:{listed:20,finished:20,missing:0,graded:20,pending:0,passed:16,failed:4,success:80,averagePoints:40.45,averagePercent:80.9,commonMax:50,highest:row(48,true),lowest:row(27,false)}};
await check('The supplied four summary lines are filled from the selected report, with correct averages and extrema',async()=>{
 assert.deepEqual(templateSummaryLines(model),['За списком — 20; складали іспит — 20; відсутні — 0.','Склали — 16; не склали — 4. Успішність групи — 80 %.','Середній результат — 40,45 із 50 (80,9 %).','Найвищий результат — 48/50 (96 %); найнижчий — 27/50 (54 %).']);
});
await check('Missing reports are not silently labelled absent, and confirmed attendance cannot exceed missing results',async()=>{
 const m={...model,summary:{...model.summary,listed:22,missing:2}};assert.ok(templateSummaryLines(m)[0].endsWith('Без підтвердженого результату — 2.'));assert.ok(templateSummaryLines(m,2)[0].endsWith('відсутні — 2.'));assert.throws(()=>templateSummaryLines(m,3),/відсутніх/);assert.throws(()=>templateSummaryLines(m,'abc'),/відсутніх/);
});
await check('An ungraded roster has initial zeros and explicitly states that evaluation is unfinished',async()=>{
 const m={questionCount:50,summary:{listed:20,finished:0,missing:20,graded:0,pending:0,passed:0,failed:0,success:null,averagePoints:null,averagePercent:null,commonMax:null,highest:null,lowest:null}};
 const lines=templateSummaryLines(m);assert.ok(lines[2].includes('0 із 50 (0 %)'));assert.ok(lines[2].includes('Оцінених робіт поки немає'));assert.ok(lines[3].includes('0/50 (0 %)'));assert.ok(lines[0].includes('відсутні — 0'));
});
await check('A corrupted binary part fails integrity checking before it can become a Word file',async()=>{
 const encoded=zipWordTemplate(parts),corrupt=encoded.slice();corrupt[30+new TextEncoder().encode(parts[0].name).length]^=1;const zip=await readOfficeArchive(corrupt);await assert.rejects(()=>zip.read(parts[0].name),/Пошкоджено/);
});
fs.mkdirSync(new URL('../verification/',import.meta.url),{recursive:true});fs.writeFileSync(new URL('../verification/word-template.json',import.meta.url),JSON.stringify({status:'passed',passed:checks.length,checks,productionRequests:0},null,2));
