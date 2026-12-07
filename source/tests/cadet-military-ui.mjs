import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {execFileSync} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import {handleHostWindow} from './fixtures/host-window.mjs';
process.env.LITAKOVA_SERVER_SOURCE=new URL('../Code.gs',import.meta.url).pathname;
const {api,context,credential,instructorToken,regressionTest,regressionBody}=await import('./fixtures/server_model.mjs');
const root=new URL('../',import.meta.url).pathname,web=path.join(root,'web'),output=path.join(root,'verification');fs.mkdirSync(output,{recursive:true});
const group=api('POST','/api/instructor/groups',instructorToken,{name:'Умовна група військових реквізитів'}).group;
const make=username=>api('POST','/api/register','',{fullName:'Однакове Умовне ПІБ',username,groupId:group.id,...credential('military-ui-synthetic')});
const a=make('military-ui-a'),b=make('military-ui-b'),test=regressionTest('Умовний тест реквізитів',4);api('POST','/api/results',a.token,regressionBody(test,'military-ui-result'));
const inviteCode=api('POST','/api/instructor/invite',instructorToken).code,teacherB=api('POST','/api/instructor/register','',{fullName:'Другий Умовний Інструктор',username:'military-ui-teacher-b',inviteCode,...credential('military-ui-teacher-password')});
const teacherA=api('GET','/api/workspace',instructorToken).user;
const profile=user=>({state:{version:1,theme:'light',session:{token:user.token,user:user.user},groups:[],accounts:{}},journal:{}});
const profiles=new Map([['teacher-a',profile({token:instructorToken,user:teacherA})],['teacher-b',profile(teacherB)],['cadet',profile(b)]]);
let dropMilitary=false;const errors=[],calls=[],checks=[];
const server=http.createServer(async(req,res)=>{
 if(handleHostWindow(req,res))return;
 try{
  const requestUrl=new URL(req.url,'http://fixture'),route=requestUrl.pathname,key=req.headers['x-lk-key']||requestUrl.searchParams.get('key'),local=profiles.get(key);res.setHeader('Cache-Control','no-store');const json=v=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(v));};
  if(['/state','/journal'].includes(route)){assert.ok(local);if(req.method==='POST'){let raw='';for await(const c of req)raw+=c;local[route==='/state'?'state':'journal']=JSON.parse(raw);json({ok:true});}else json(local[route==='/state'?'state':'journal']);return;}
  if(route==='/clock'){json({ok:true,uptime:100000+performance.now(),launchId:key});return;}
  if(route.startsWith('/updates/')){json({ok:true,state:2,message:'Актуальна версія'});return;}
  if(route==='/rpc'){let raw='';for await(const c of req)raw+=c;const p=JSON.parse(raw);calls.push({...p,fixtureClient:key});const reply=context.doPost({postData:{contents:raw}}).text;if(dropMilitary&&p.path.endsWith('/military')){dropMilitary=false;json({ok:false,code:'NETWORK',error:'Ізольовано втрачено підтвердження реквізитів'});return;}res.setHeader('Content-Type','application/json');res.end(reply);return;}
  const file=path.resolve(web,route==='/'?'index.html':route.slice(1));if(!file.startsWith(web+path.sep)){res.statusCode=404;res.end();return;}res.setHeader('Content-Type',({'.js':'text/javascript','.html':'text/html','.css':'text/css','.png':'image/png','.ttf':'font/ttf'})[path.extname(file)]||'application/octet-stream');res.end(fs.readFileSync(file));
 }catch(error){errors.push(error.message);res.statusCode=500;res.end('Isolated fixture failure');}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));let browser,pa,pb;
const nav=(page,name)=>page.evaluate(async name=>(await import('/app.js')).navigate(name),name);
async function card(page,person){await nav(page,'cadets');await page.locator('#filter').fill(person.user.username);await page.locator(`[data-action=cadet-card][data-id="${person.user.id}"]`).click();await page.locator('.cadet-military-fields').waitFor();await page.locator('.topbar [data-action=refresh]:not([disabled])').waitFor();}
const click=(page,action)=>page.locator(`[data-action="${action}"]`).first().click();
const unit=page=>page.locator('#cadet-military-unit'),rank=page=>page.locator('#cadet-military-rank');
async function until(fn){for(let i=0;i<200;i++){if(fn())return;await delay(20);}assert.fail('Fixture did not become ready');}
async function check(name,fn){await fn();checks.push(name);console.log('PASS '+name);}
const writes=()=>calls.filter(p=>p.path.endsWith('/military'));
async function open(key){const ctx=await browser.newContext({viewport:{width:1440,height:1000},locale:'uk-UA'}),page=await ctx.newPage();page.on('pageerror',error=>errors.push(error.message));await page.goto('http://127.0.0.1:'+server.address().port+'/?key='+key);await page.locator('.layout').waitFor();await page.locator('.topbar [data-action=refresh]:not([disabled])').waitFor();return page;}
async function saved(page,expected){await page.waitForFunction(expected=>document.querySelector('#cadet-military-unit')?.value===expected&&!document.querySelector('#cadet-military-unit').disabled&&document.querySelector('[data-action=card-military-save]').disabled,expected);}
async function word(page,custom=false){await nav(page,'results');await page.locator('.topbar [data-action=refresh]:not([disabled])').waitFor();await click(page,'word-statement');await page.locator('[name=groupId]').selectOption(String(group.id));await page.locator('[name=testId]').selectOption(String(test.id));if(custom){const file=path.join(output,'military-word-template.docx');execFileSync('python3',[path.join(root,'tests/word_template_fixture.py'),file]);await page.locator('#word-template-file').setInputFiles(file);await page.locator('#word-template-status').filter({hasText:'military-word-template.docx'}).waitFor();}
 const before=calls.filter(p=>p.path==='/api/instructor/reports/results').length,waiting=page.waitForEvent('download');await page.locator('#dialog-form .primary').click();const event=await waiting,file=path.join(output,'cadet-military-'+(custom?'template':'standard')+'.docx');await event.saveAs(file);await page.locator('#modal').waitFor({state:'hidden'});assert.equal(calls.filter(p=>p.path==='/api/instructor/reports/results').length,before+1);
 execFileSync('python3',['-c',"import sys;from docx import Document;d=Document(sys.argv[1]);rows=d.tables[0].rows[1:];assert len(rows)==2;filled=[r for r in rows if r.cells[1].text=='А0000'];assert len(filled)==1;assert filled[0].cells[2].text=='сержант';assert len([r for r in rows if not r.cells[1].text and not r.cells[2].text])==1",file]);}
try{
 browser=await chromium.launch({headless:true,args:['--no-sandbox'],...(process.env.LITAKOVA_CHROMIUM_EXECUTABLE?{executablePath:process.env.LITAKOVA_CHROMIUM_EXECUTABLE}:{})});pa=await open('teacher-a');pb=await open('teacher-b');await card(pa,a);await card(pb,a);
 await check('An instructor sees optional empty unit and rank fields without creating storage',async()=>{assert.equal(await unit(pa).inputValue(),'');assert.equal(await rank(pa).inputValue(),'');assert.equal(await pa.locator('[data-action=card-military-save]').isDisabled(),true);assert.equal(context.cadetMilitarySheet_(false),null);});
 await check('Typing stores a private local draft without posting metadata and it survives restart',async()=>{const before=writes().length;await unit(pa).fill('0012');await rank(pa).fill('старший солдат');await until(()=>profiles.get('teacher-a').state.accounts[teacherA.id]?.cadetMilitaryDrafts?.[a.user.id]?.militaryRank==='старший солдат');assert.equal(writes().length,before);await pa.reload();await pa.locator('.layout').waitFor();await card(pa,a);assert.equal(await unit(pa).inputValue(),'0012');assert.equal(await rank(pa).inputValue(),'старший солдат');});
 await check('Lost acknowledgement retains one immutable write and retry confirms it without duplicating rows',async()=>{dropMilitary=true;const before=writes().length;await click(pa,'card-military-save');await pa.locator('#cadet-military-status').filter({hasText:'Ізольовано втрачено'}).waitFor();assert.equal(await unit(pa).isDisabled(),true);assert.equal(writes().length,before+1);const first=writes().at(-1).body;await click(pa,'card-military-save');await saved(pa,'0012');assert.equal(writes().length,before+2);assert.deepEqual(writes().at(-1).body,first);assert.equal(context.dataRows_('cadetMilitary').filter(r=>String(r[0])===String(a.user.id)).length,1);});
 await check('Another actual instructor browser reads the saved unit and rank through the existing card request',async()=>{await click(pb,'card-military-reload');await saved(pb,'0012');assert.equal(await rank(pb).inputValue(),'старший солдат');});
 await check('A stale edit from the first PC cannot overwrite a newer edit on the second PC',async()=>{await unit(pb).fill('А0000');await rank(pb).fill('сержант');await click(pb,'card-military-save');await saved(pb,'А0000');await rank(pa).fill('молодший сержант');await click(pa,'card-military-save');await pa.locator('#cadet-military-status').filter({hasText:'інший інструктор'}).waitFor();assert.equal(api('GET','/api/instructor/cadets/'+a.user.id,instructorToken,{includeMaterials:false}).cadet.militaryUnit,'А0000');await click(pa,'card-military-reload');await saved(pa,'А0000');assert.equal(await rank(pa).inputValue(),'сержант');});
 await check('Namesake cadets and their private unsaved drafts remain separate',async()=>{await unit(pa).fill('0099');await card(pa,b);assert.equal(await unit(pa).inputValue(),'');assert.equal(await rank(pa).inputValue(),'');await card(pa,a);assert.equal(await unit(pa).inputValue(),'0099');await click(pa,'card-military-reload');await saved(pa,'А0000');});
 await check('Standard Word automatically places saved unit and rank into the matching cadet row using one report read',async()=>{await word(pa);});
 await check('The instructor personal Word template receives the same saved unit and rank without additional requests',async()=>{await word(pa,true);});
 await check('The military fields fit narrow windows in light and dark themes',async()=>{await card(pa,a);for(const width of [1440,900,480,320]){await pa.setViewportSize({width,height:900});assert.equal(await pa.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);}await click(pa,'theme');assert.equal(await pa.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await pa.screenshot({path:path.join(output,'cadet-military-narrow.png'),fullPage:true});});
 await check('Cadets do not see instructor metadata editing or issue profile requests',async()=>{const pc=await open('cadet');await nav(pc,'more');assert.equal(await pc.locator('#cadet-military-unit').count(),0);assert.equal(calls.filter(p=>p.fixtureClient==='cadet'&&p.path.includes('/api/instructor/cadets/')).length,0);await pc.close();});
 assert.deepEqual(errors,[]);fs.writeFileSync(path.join(output,'cadet-military-ui.json'),JSON.stringify({status:'passed',passed:checks.length,checks,actualAppAndServer:true,actualInstructorBrowsers:2,wordParsersVerified:true,productionRequests:0,pageErrors:errors},null,2));
}finally{await browser?.close();await new Promise(r=>server.close(r));}
