import {handleHostWindow} from './fixtures/host-window.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
const {api,context,instructorToken,credential,regressionTest,regressionBody}=await import('./fixtures/server_model.mjs');
const root=new URL('../',import.meta.url).pathname,web=path.join(root,'web'),teacher=context.publicUser_(context.requireSession_(instructorToken));
const group=api('POST','/api/instructor/groups',instructorToken,{name:'Умовна група Word'}).group;
const cadet=api('POST','/api/register','',{fullName:'Умовний курсант Word',username:'word_ui_cadet',groupId:group.id,...credential('word-ui-password')});
const second=api('POST','/api/register','',{fullName:'Умовний курсант без результату',username:'word_ui_missing',groupId:group.id,...credential('word-ui-missing')});
const test=regressionTest('Умовний тест Word',4);api('POST','/api/results',cadet.token,regressionBody(test,'word-ui-result'));
let state={version:1,theme:'light',session:{token:instructorToken,user:teacher},groups:[],accounts:{}},journal={},failure=false,corrupt=false,gate=null;
const checks=[],errors=[],calls=[],assets=[];
fs.mkdirSync(path.join(root,'verification'),{recursive:true});
const customFixture=path.join(root,'verification/word-custom-fixture.docx'),wrongFixture=path.join(root,'verification/word-wrong-fixture.docx');
execFileSync('python3',[path.join(root,'tests/word_template_fixture.py'),customFixture]);
execFileSync('python3',[path.join(root,'tests/word_template_fixture.py'),wrongFixture,'50']);
const server=http.createServer(async(req,res)=>{
 if(handleHostWindow(req,res))return;
 try{
  const route=new URL(req.url,'http://localhost').pathname;res.setHeader('Cache-Control','no-store');const json=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
  if(['/state','/journal'].includes(route)){if(req.method==='POST'){let raw='';for await(const c of req)raw+=c;if(route==='/state')state=JSON.parse(raw);else journal=JSON.parse(raw);json({ok:true});}else json(route==='/state'?state:journal);return;}
  if(route==='/clock'){json({ok:true,uptime:100000+performance.now(),launchId:'word-ui'});return;}
  if(route.startsWith('/updates/')){json({ok:true,state:2,message:'Актуальна версія'});return;}
  if(route==='/rpc'){
   let raw='';for await(const c of req)raw+=c;const p=JSON.parse(raw);calls.push(p);
   if(p.path==='/api/instructor/reports/results'){
    if(gate)await gate.promise;
    if(failure){failure=false;json({ok:false,code:'REPORT_UNAVAILABLE',error:'Ізольовано не вдалося завантажити відомість'});return;}
    const reply=JSON.parse(context.doPost({postData:{contents:raw}}).text);if(corrupt&&reply.results?.length)reply.results[0].score=1;json(reply);return;
   }
   res.setHeader('Content-Type','application/json');res.end(context.doPost({postData:{contents:raw}}).text);return;
  }
  const file=path.resolve(web,route==='/'?'index.html':route.slice(1));if(!file.startsWith(web+path.sep)){res.writeHead(404);res.end();return;}
  assets.push(route);res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.ttf':'font/ttf'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));
 }catch(error){errors.push(error.message);res.writeHead(500);res.end('Isolated fixture failure');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser,page;
const nav=name=>page.evaluate(async name=>(await import('/app.js')).navigate(name),name);
const click=action=>page.locator(`[data-action="${action}"]`).first().click();
const reports=()=>calls.filter(p=>p.path==='/api/instructor/reports/results');
async function check(name,run){await run();checks.push(name);console.log('PASS '+name);}
async function waitFor(fn){for(let i=0;i<200;i++){if(fn())return;await delay(20);}assert.fail('Timed out waiting for fixture');}
const selected=async()=>{await page.locator('[name=groupId]').selectOption(String(group.id));await page.locator('[name=testId]').selectOption(String(test.id));};
async function download(waiting,name){const event=await waiting;await event.saveAs(path.join(root,'verification',name));return event;}
try{
 browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.LITAKOVA_CHROMIUM_EXECUTABLE?{executablePath:process.env.LITAKOVA_CHROMIUM_EXECUTABLE}:{})});
 page=await browser.newPage({viewport:{width:1440,height:1000},locale:'uk-UA',timezoneId:'Europe/Kyiv'});page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+server.address().port+'/?key=word-ui-host-secret');await page.locator('.layout').waitFor();await nav('results');await page.locator('.topbar [data-action=refresh]:not([disabled])').waitFor();
 await check('A teacher can open the lazy Word form without any report request',async()=>{
  assert.equal(assets.some(p=>p.includes('word-statement')),false);const before=reports().length;await click('word-statement');await page.locator('.word-report-form').waitFor();await selected();assert.equal(reports().length,before);assert.ok(assets.includes('/word-statement.js'));
  await page.screenshot({path:path.join(root,'verification/word-report-form.png'),fullPage:true});
 });
 await check('One explicit save makes one filtered read and downloads a real editable DOCX',async()=>{
  const before=reports().length,waiting=page.waitForEvent('download');await page.locator('#dialog-form button.primary').click();const event=await download(waiting,'word-ui-roster.docx');await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(reports().length,before+1);const request=reports().at(-1);assert.equal(request.method,'GET');assert.equal(request.body.groupId,String(group.id));assert.equal(request.body.testId,String(test.id));assert.equal(request.body.query,'');assert.ok(event.suggestedFilename().endsWith('.docx'));
  execFileSync('python3',['-c',"import sys;from docx import Document;d=Document(sys.argv[1]);assert len(d.tables[0].rows)==3;t='\\n'.join(p.text for p in d.paragraphs);assert 'без підтвердженого результату — 1' in t;assert 'Склали — 1; не склали — 0' in t;assert any(c.text=='Немає результату' for r in d.tables[0].rows for c in r.cells)",path.join(root,'verification/word-ui-roster.docx')]);
 });
 await check('Retake mode explicitly selects saved-result participants without including missing cadets',async()=>{
  await click('word-statement');await selected();await page.locator('[name=kind]').selectOption('retake');assert.equal(await page.locator('[name=scope]').inputValue(),'results');await page.locator('[name=documentNo]').fill('2');
  const waiting=page.waitForEvent('download');await page.locator('#dialog-form button.primary').click();const event=await download(waiting,'word-ui-retake.docx');assert.ok(event.suggestedFilename().includes('перездача'));await page.locator('#modal').waitFor({state:'hidden'});
  execFileSync('python3',['-c',"import sys;from docx import Document;d=Document(sys.argv[1]);assert len(d.tables[0].rows)==2;assert 'ПЕРЕЗДАЧА' in '\\n'.join(p.text for p in d.paragraphs)",path.join(root,'verification/word-ui-retake.docx')]);
 });
 await check('A failed read keeps the form and can be retried without losing selected fields',async()=>{
  await click('word-statement');await selected();failure=true;const before=reports().length;await page.locator('#dialog-form button.primary').click();await page.getByText('Ізольовано не вдалося завантажити відомість',{exact:true}).waitFor();assert.equal(reports().length,before+1);assert.equal(await page.locator('[name=testId]').inputValue(),String(test.id));
  const waiting=page.waitForEvent('download');await page.locator('#dialog-form button.primary').click();await download(waiting,'word-ui-retry.docx');await page.locator('#modal').waitFor({state:'hidden'});assert.equal(reports().length,before+2);
 });
 await check('Inconsistent grades stop export rather than generating a false statement',async()=>{
  await click('word-statement');await selected();corrupt=true;const before=reports().length;await page.locator('#dialog-form button.primary').click();await page.getByText('Відсоток однієї роботи не відповідає збереженим балам.',{exact:false}).waitFor();assert.equal(reports().length,before+1);assert.equal(await page.locator('#modal').evaluate(e=>e.open),true);corrupt=false;await click('cancel-modal');
 });
 await check('Duplicate submit has one flight; cancelling discards its delayed reply and keeps a new dialog open',async()=>{
  await click('word-statement');await selected();let release;gate={promise:new Promise(resolve=>release=resolve)};const before=reports().length;let downloads=0;const onDownload=()=>downloads++;page.on('download',onDownload);
  await page.locator('#dialog-form').evaluate(form=>{form.requestSubmit();form.requestSubmit();});await waitFor(()=>reports().length===before+1);await click('cancel-modal');await click('word-statement');await selected();release();gate=null;await delay(300);assert.equal(downloads,0);assert.equal(reports().length,before+1);assert.equal(await page.locator('#modal').evaluate(e=>e.open),true);page.off('download',onDownload);await click('cancel-modal');
 });
 await check('Selecting a personal template stores it only on the teacher PC without any report or cloud upload',async()=>{
  await click('word-statement');await selected();const before=reports().length;await page.locator('#word-template-file').setInputFiles(customFixture);await page.locator('#word-template-status').filter({hasText:'word-custom-fixture.docx'}).waitFor();
  assert.equal(reports().length,before);const stored=state.accounts[teacher.id].wordStatementTemplate;assert.equal(stored.protocol,1);assert.equal(await page.locator('#word-use-template').isChecked(),true);assert.ok(!JSON.stringify(calls).includes(stored.base64));await click('cancel-modal');
 });
 await check('The personal template survives restart and one read fills the original table and four final summary lines',async()=>{
  await page.reload();await page.locator('.layout').waitFor();await nav('results');await page.locator('.topbar [data-action=refresh]:not([disabled])').waitFor();await click('word-statement');await selected();assert.equal(await page.locator('#word-use-template').isChecked(),true);await page.locator('[name=documentNo]').fill('7');
  const before=reports().length,waiting=page.waitForEvent('download');await page.locator('#dialog-form button.primary').click();await download(waiting,'word-ui-custom.docx');await page.locator('#modal').waitFor({state:'hidden'});assert.equal(reports().length,before+1);
  execFileSync('python3',['-c',"import sys;from zipfile import ZipFile;from docx import Document;a,b=map(ZipFile,sys.argv[1:]);assert a.namelist()==b.namelist();assert [n for n in a.namelist() if a.read(n)!=b.read(n)]==['word/document.xml'];d=Document(sys.argv[2]);assert len(d.tables[0].rows)==3;t='\\n'.join(p.text for p in d.paragraphs);assert 'Незмінна титульна сторінка та правила шаблону.' in t;assert 'Умовний підпис голови комісії — зберегти без змін.' in t;assert 'ЕКЗАМЕНАЦІЙНА ВІДОМІСТЬ № 7' in t;assert 'За списком — 2; складали іспит — 1; відсутні — 0.' in t;assert 'Без підтвердженого результату — 1' in t;assert 'Середній результат — 4 із 4 (100 %).' in t;assert 'Найвищий результат — 4/4 (100 %)' in t;assert 'Умовний курсант Word' in d.tables[0].cell(2,3).text or 'Умовний курсант Word' in d.tables[0].cell(1,3).text",customFixture,path.join(root,'verification/word-ui-custom.docx')]);
 });
 await check('A template for a different question count is rejected locally before any report request',async()=>{
  await click('word-statement');await selected();await page.locator('#word-template-file').setInputFiles(wrongFixture);await page.locator('#word-template-status').filter({hasText:'word-wrong-fixture.docx'}).waitFor();const before=reports().length;
  await page.locator('#dialog-form button.primary').click();await page.getByText('У шаблоні зазначено 50 питань, а в обраному тесті — 4.',{exact:false}).waitFor();assert.equal(reports().length,before);await page.locator('#word-template-file').setInputFiles(customFixture);await page.locator('#word-template-status').filter({hasText:'word-custom-fixture.docx'}).waitFor();await click('cancel-modal');
 });
 await check('Only instructor-confirmed absence is entered, while zero, pending and mixed scores remain distinct',async()=>{
  await click('word-statement');await selected();await page.locator('details summary').click();await page.locator('[name=absentCount]').fill('1');const waiting=page.waitForEvent('download');await page.locator('#dialog-form button.primary').click();await download(waiting,'word-ui-custom-absence.docx');await page.locator('#modal').waitFor({state:'hidden'});
  execFileSync('python3',['-c',"import sys;from docx import Document;t='\\n'.join(p.text for p in Document(sys.argv[1]).paragraphs);assert 'За списком — 2; складали іспит — 1; відсутні — 1.' in t;assert 'Без підтвердженого результату — 1' not in t",path.join(root,'verification/word-ui-custom-absence.docx')]);
  await click('word-statement');await page.locator('#word-forget-template').click();await page.locator('#word-template-status').filter({hasText:'Шаблон не обрано'}).waitFor();assert.equal(state.accounts[teacher.id].wordStatementTemplate,null);await click('cancel-modal');
 });
 await check('Template XML validation rejects external resources, unsafe entities and damaged tables without a cloud request',async()=>{
  const stored=fs.readFileSync(customFixture).toString('base64'),before=reports().length;
  const result=await page.evaluate(async base64=>{
   const {readWordTemplate,zipWordTemplate}=await import('/word-template.js'),bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0)),template=await readWordTemplate(bytes),errors=[];
   for(const [name,change] of [['external',parts=>[...parts,{name:'word/_rels/external.xml.rels',data:'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="bad" Type="link" Target="https://invalid.example/private" TargetMode="External"/></Relationships>'}]],['entity',parts=>parts.map(p=>p.name==='word/document.xml'?{...p,data:'<!DOCTYPE x [<!ENTITY bomb "secret">]><x>&bomb;</x>'}:p)],['table',parts=>parts.map(p=>p.name==='word/document.xml'?{...p,data:new TextDecoder().decode(p.data).replace('ПІБ курсанта','Змінена колонка')}:p)]]){
    try{await readWordTemplate(zipWordTemplate(change(template.parts)));errors.push(name+':accepted');}catch{errors.push(name+':rejected');}
   }
   return errors;
  },stored);assert.deepEqual(result,['external:rejected','entity:rejected','table:rejected']);assert.equal(reports().length,before);
 });
 await check('Word controls fit a narrow window in the actual dark-theme application',async()=>{
  await nav('more');await click('theme');await page.setViewportSize({width:460,height:800});await nav('results');await click('word-statement');await selected();await page.locator('details summary').click();assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);assert.equal(await page.locator('#modal').evaluate(e=>e.scrollWidth>e.clientWidth),false);await page.screenshot({path:path.join(root,'verification/word-report-narrow.png'),fullPage:true});await click('cancel-modal');
 });
 await page.close();state={version:1,theme:'light',session:{token:second.token,user:second.user},groups:[],accounts:{}};journal={};const assetStart=assets.length;
 page=await browser.newPage({viewport:{width:1280,height:800},locale:'uk-UA'});page.on('pageerror',e=>errors.push(e.message));await page.goto('http://127.0.0.1:'+server.address().port+'/?key=word-ui-host-secret');await page.locator('.layout').waitFor();await nav('results');
 await check('Cadets never load Word export code, see Word controls or request instructor report data',async()=>{
  assert.equal(await page.locator('[data-action=word-statement]').count(),0);assert.equal(assets.slice(assetStart).some(p=>p.includes('word-statement')||p.includes('word-template')||p.includes('diagnostics')),false);assert.equal(calls.filter(p=>p.token===second.token&&p.path==='/api/instructor/reports/results').length,0);
 });
 await check('Manual diagnostics use no server request and contain no cadet credentials or identity',async()=>{
  await nav('more');await page.locator('.topbar [data-action=refresh]:not([disabled])').waitFor();await page.waitForLoadState('networkidle');const before=calls.length,waiting=page.waitForEvent('download');await click('diagnostics');await download(waiting,'word-ui-diagnostics.json');assert.equal(calls.length,before);
  const raw=fs.readFileSync(path.join(root,'verification/word-ui-diagnostics.json'),'utf8'),value=JSON.parse(raw);assert.equal(value.diagnosticsProtocol,1);assert.equal(value.session.role,'cadet');for(const secret of [second.token,second.user.username,second.user.fullName,'word-ui-host-secret','word-ui-missing'])assert.ok(!raw.includes(secret));assert.ok(raw.length<2000);
 });
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(root,'verification/word-statement-ui.json'),JSON.stringify({status:'passed',passed:checks.length,checks,actualAppAndServer:true,productionRequests:0,wordOpenRequests:0,wordSaveRequests:1,diagnosticRequests:0,cadetWordModules:0,pageErrors:errors},null,2));
}finally{if(gate)throw Error('Unreleased fixture gate');if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
