// Render the shipped runner, keeping all real exam text in private local files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {chromium} from 'playwright';
import * as C from '../web/core.js';

const root=new URL('../',import.meta.url).pathname,web=path.join(root,'web');
const privateFile=process.env.LITAKOVA_LAYOUT_EXAM;
const source=privateFile?JSON.parse(fs.readFileSync(privateFile,'utf8')):null;
const test=source?{...source,questions:source.questions.map(q=>({id:q.id,type:q.type||'choice',text:q.text,answers:q.answers?.map(a=>({id:a.id,text:a.text}))||[]}))}:{
 id:'layout-check',title:'Перевірка відображення іспиту',mode:'exam',questions:Array.from({length:50},(_,i)=>({id:'q'+i,type:'choice',text:'Уважно прочитайте запитання й порівняйте чотири наведені варіанти. Яка відповідь найточніше відповідає наведеній умові завдання?',answers:Array.from({length:4},(_,j)=>({id:'a'+i+'-'+j,text:'Варіант '+(j+1)+'. '+('Повний текст відповіді має залишатися видимим та доступним для вибору. ').repeat(2)}))}))
};
const runner=fs.readFileSync(path.join(web,'app.js'),'utf8').match(/^function runner\(\)\{.*$/m)?.[0];
assert.ok(runner);
const run={test,index:0,answers:{},examProtocol:1};
const person={fullName:'Умовний Курсант Перевірочний',groupName:'Навчальна група'};
const notice=()=>'<div id="exam-state" class="sync-status" role="status"><span>Спробу збережено в акаунті. Можна продовжити з іншого ПК.</span><button data-action="sync-exam">Зберегти зараз</button></div>';
const render=new Function('C','account','user','examSession','examNotice','storageNotice','e','id',`return (${runner});`)(C,()=>({run}),()=>person,{editable:()=>true},notice,()=>'',C.esc,C.id);
const server=http.createServer((req,res)=>{
 const url=new URL(req.url,'http://local');res.setHeader('Cache-Control','no-store');
 if(url.pathname==='/style.css'){res.setHeader('Content-Type','text/css');res.end(fs.readFileSync(path.join(web,'style.css')));return;}
 res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html lang="uk"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/style.css"><body><main id="app">'+render()+'</main></body></html>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const checks=[],sweeps=[],output=path.join(root,privateFile?'.private/answer-layout':'verification');fs.mkdirSync(output,{recursive:true});
let browser;
try{
 browser=await chromium.launch({headless:true,args:['--no-sandbox'],executablePath:process.env.LITAKOVA_CHROMIUM_EXECUTABLE});
 const page=await browser.newPage({locale:'uk-UA'});
 for(const size of [{width:1920,height:960},{width:1366,height:650},{width:1093,height:550},{width:910,height:512}]){
  await page.setViewportSize(size);let bottom=0;
  await page.goto('http://127.0.0.1:'+server.address().port);
  for(let q=0;q<test.questions.length;q++){
   run.index=q;await page.locator('#app').evaluate((el,html)=>{el.innerHTML=html;scrollTo(0,0);},render());
   const layout=await page.locator('.run-answers').evaluate(el=>({answers:[...el.querySelectorAll('.answer')].map(a=>{const r=a.getBoundingClientRect(),s=a.querySelector('span');return {top:r.top,bottom:r.bottom,unclipped:s.scrollHeight<=s.clientHeight+1};}),overflow:document.documentElement.scrollWidth>innerWidth+1,scrollY}));
   assert.equal(layout.answers.length,4);assert.equal(layout.overflow,false);assert.equal(layout.scrollY,0);
   assert.ok(await page.locator('.run-answers').evaluate(el=>el.scrollHeight<=el.clientHeight+1),'Answers must not be clipped inside their fieldset');
   assert.ok(layout.answers.every(a=>a.top>=0&&a.bottom<=size.height&&a.unclipped),`Four complete choices must fit at ${size.width}x${size.height}, question ${q+1}; bottom=${Math.ceil(Math.max(...layout.answers.map(a=>a.bottom)))}`);
   bottom=Math.max(bottom,...layout.answers.map(a=>a.bottom));
  }
  await page.screenshot({path:path.join(output,`answer-layout-${size.width}x${size.height}.png`),fullPage:true});
  sweeps.push({...size,questions:test.questions.length,maxAnswerBottom:Math.ceil(bottom)});
 }
 checks.push('All four complete choices fit in each desktop viewport, including reduced space at 125% and 150% scaling');
 const last=page.locator('[data-run-answer]').last();await last.focus();await page.keyboard.press('Space');assert.equal(await last.isChecked(),true);
 checks.push('Fourth choice supports keyboard selection');
 await page.locator('.runner-navigation summary').click();assert.equal(await page.locator('.question-nav button').count(),test.questions.length);
 await page.locator('.question-nav button').last().scrollIntoViewIfNeeded();assert.equal(await page.locator('.question-nav button').last().isVisible(),true);
 checks.push('Expandable index retains every question and permits scrolling to the last question');
 await page.setViewportSize({width:390,height:844});await page.reload();
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.equal(await page.locator('.answer').count(),4);
 assert.ok(await page.locator('.answer').evaluateAll(els=>els[1].getBoundingClientRect().top>=els[0].getBoundingClientRect().bottom));
 checks.push('Narrow windows use one column without losing text or horizontal page overflow');
 // Pathological content may scroll vertically, but must never be clipped.
 if(!privateFile){
  test.questions=[{id:'long',text:'Довгий текст питання. '.repeat(80),answers:Array.from({length:6},(_,i)=>({id:'long-'+i,text:'Довга відповідь без обрізання. '.repeat(50)}))}];run.index=0;
  await page.setViewportSize({width:910,height:512});await page.reload();
  assert.equal(await page.locator('.answer').count(),6);
  assert.ok(await page.locator('.answer').evaluateAll(els=>els.every(el=>el.scrollHeight<=el.clientHeight+1)));
  await page.locator('[data-run-answer]').last().check();assert.ok(await page.locator('[data-run-answer]').last().isChecked());
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  checks.push('Very long questions and six answers remain complete and selectable through ordinary vertical scrolling');
  test.questions=[{id:'written',type:'written',text:'Письмова відповідь',maxPoints:3,answers:[]}];await page.reload();
  await page.locator('[data-run-written]').fill('Збережений письмовий текст');
  const box=await page.locator('[data-run-written]').boundingBox();assert.ok(box.width>800);assert.equal(await page.locator('[data-run-written]').inputValue(),'Збережений письмовий текст');
  checks.push('Written answers retain the full panel width');
  run.examProtocol=0;test.mode='training';await page.reload();assert.match(await page.locator('.runner-top').innerText(),/Час проходження/);
  checks.push('Training uses the same readable runner');
 }
 const report={version:C.APP_VERSION,date:new Date().toISOString(),privateQuestionInput:Boolean(privateFile),realQuestionTextPublished:false,sweeps,checks};
 fs.writeFileSync(path.join(output,'answer-layout.json'),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report));
}finally{await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
