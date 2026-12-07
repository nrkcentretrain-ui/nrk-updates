// Instructor-only, lazy-loaded export. Opening the form performs no API requests.
import {statementTests} from './statement.js';
import {buildWordStatement,wordStatementBytes,wordStatementFilename,DOCX_MIME} from './word-statement.js';
import {esc as e} from './core.js';
import {readWordTemplate,fillWordTemplate,storeWordTemplate,restoreWordTemplate,checkWordTemplateQuestions,WORD_TEMPLATE_MAX_BYTES} from './word-template.js';

export function openWordStatement({session,groups,tests,results,filters,settings={},template=null,current,rpc,dialog,modal,download,saveSettings,saveTemplate,toast}){
 if(session?.user?.role!=='instructor'||!current())return;
 const choices=statementTests(tests,results);
 if(!groups.length||!choices.length)throw Error('Для відомості потрібні навчальна група й тест. Оновіть дані.');
 const select=(name,label,items,value)=>`<label class="field">${label}<select name="${name}" required><option value="">Оберіть зі списку</option>${items.map(x=>`<option value="${e(x.id)}" ${String(x.id)===String(value)?'selected':''}>${e(x.title||x.name)}${items.filter(y=>(y.title||y.name)===(x.title||x.name)).length>1?' · №'+e(x.id):''}</option>`).join('')}</select></label>`;
 const input=(name,label,max,placeholder='')=>`<label class="field">${label}<input name="${name}" maxlength="${max}" value="${e(settings[name]||'')}" placeholder="${e(placeholder)}"></label>`;
 let form,busy=false,loading=false,stored=template,prepared=null;
 dialog('Екзаменаційна відомість Word',`<p>Таблиця, підсумки та місця для підписів. Документ можна редагувати у Word.</p><section class="word-template-picker"><label class="check"><input type="checkbox" id="word-use-template" ${stored?'checked':'disabled'}>Використати мій шаблон Word</label><p id="word-template-status" class="muted">${stored?e(stored.name):'Шаблон не обрано. Буде стандартна відомість.'}</p><div class="actions"><button type="button" id="word-pick-template">Обрати шаблон DOCX</button><button type="button" id="word-forget-template" ${stored?'':'disabled'}>Прибрати шаблон</button></div><input type="file" id="word-template-file" accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden><p class="muted">Шаблон зберігається лише на цьому ПК. Його оформлення, емблема й підписи залишаються; таблиця та підсумки заповнюються автоматично.</p></section>${select('groupId','Група',groups,filters.groupId)}${select('testId','Тест / окремий тест перездачі',choices,filters.testId)}<div class="word-report-grid"><label class="field">Вид відомості<select name="kind"><option value="exam">Іспит</option><option value="retake">Перездача</option></select></label><label class="field">Кого включити<select name="scope"><option value="roster">Увесь список групи та збережені роботи</option><option value="results">Лише курсанти зі збереженим результатом</option></select></label><label class="field">Дата відомості<input type="date" name="date" required value="${e(new Date().toLocaleDateString('sv-SE'))}"></label><label class="field">Номер відомості<input name="documentNo" maxlength="40" placeholder="Наприклад, 2"></label></div><p id="word-report-scope" class="muted" role="status">Для кожного курсанта береться останній результат лише обраного тесту. Без результату — окрема позначка.</p><details><summary>Назва комісії, поріг та підписи</summary>${input('commission','Комісія',200,'НРК Комісія')}${input('subtitle','Підзаголовок',160,'з теоретичної підготовки')}<label class="field">Прохідний поріг, % (необов’язково)<input type="number" name="passingPercent" min="1" max="100" step="1" placeholder="Як у налаштуваннях тесту"></label><div class="word-report-grid">${input('chairRank','Звання голови комісії',80)}${input('chairName','ПІБ голови комісії',160)}${input('memberRank','Звання члена комісії / інструктора',80)}${input('memberName','ПІБ члена комісії / інструктора',160)}</div><label class="field">Відсутні, підтверджено інструктором (для власного шаблону)<input type="number" name="absentCount" min="0" max="500" step="1" value="0"></label><p class="muted">Неотриманий результат сам по собі не означає неявку. Ці реквізити зберігаються лише на цьому ПК. В/ч, звання курсантів і підписи можна вписати у Word.</p></details><p class="muted">Дані завантажуються після «Зберегти Word». Відсутність результату не означає «не склав» або «відсутній».</p>`,async values=>{
  if(busy||loading||!current()||!modal.open||modal.querySelector('form')!==form)return false;
  const selectedTemplate=form.querySelector('#word-use-template').checked?stored:null;
  busy=true;templateControls();const button=form.querySelector('.primary');button.textContent='Готуємо Word…';form.setAttribute('aria-busy','true');
  const valid=()=>current()&&modal.open&&modal.querySelector('form')===form;
  try{
   const test=tests.find(t=>String(t.id)===String(values.testId));
   if(selectedTemplate){prepared??=await readWordTemplate(restoreWordTemplate(selectedTemplate));if(!valid())return false;checkWordTemplateQuestions(prepared,test?.questionCount);}
   const reply=await rpc('GET','/api/instructor/reports/results',{groupId:values.groupId,testId:values.testId,query:''},session.token);
   if(!valid())return false;
   const model=buildWordStatement(reply,{...values,instructor:session.user,questionCountHint:test?.questionCount});
   const bytes=selectedTemplate?fillWordTemplate(prepared,model,{absentCount:values.absentCount}):wordStatementBytes(model);
   if(!valid())return false;
   download(bytes,wordStatementFilename(model),DOCX_MIME);
   const prefs=Object.fromEntries(['commission','subtitle','chairRank','chairName','memberRank','memberName'].map(key=>[key,model[key]]));
   try{await saveSettings(prefs);}catch{if(valid())toast('Word підготовлено. Реквізити не вдалося зберегти на ПК.');return valid()?undefined:false;}
   if(!valid())return false;
   toast(`Word підготовлено · курсантів: ${model.summary.listed} · результатів: ${model.summary.finished}.`);
  }finally{busy=false;templateControls();button.textContent='Зберегти Word';form.removeAttribute('aria-busy');}
 },'Зберегти Word');
 form=modal.querySelector('form');form.classList.add('word-report-form');
 const valid=()=>current()&&modal.open&&modal.querySelector('form')===form;
 const fileInput=form.querySelector('#word-template-file'),choose=form.querySelector('#word-pick-template'),forget=form.querySelector('#word-forget-template'),use=form.querySelector('#word-use-template'),status=form.querySelector('#word-template-status');
 function templateControls(){if(!form)return;const disabled=busy||loading;for(const control of form.querySelectorAll('input,select'))control.disabled=disabled;form.querySelector('#word-pick-template').disabled=disabled;form.querySelector('#word-forget-template').disabled=disabled||!stored;form.querySelector('#word-use-template').disabled=disabled||!stored;}
 choose.onclick=()=>{if(busy||loading)return;fileInput.value='';fileInput.click();};
 fileInput.onchange=async()=>{
  const file=fileInput.files[0];if(!file||busy||loading||!valid())return;loading=true;templateControls();form.querySelector('.primary').disabled=true;
  try{
   if(!/\.docx$/i.test(file.name)||file.size>WORD_TEMPLATE_MAX_BYTES)throw Error('Оберіть шаблон .docx розміром до 4 МБ.');
   const bytes=new Uint8Array(await file.arrayBuffer()),loaded=await readWordTemplate(bytes);if(!valid())return;
   const next=storeWordTemplate(bytes,file.name);await saveTemplate(next);if(!valid())return;stored=next;prepared=loaded;use.checked=true;status.textContent=next.name;toast('Шаблон збережено на цьому ПК.');
  }catch(error){if(valid())toast(error.message);}finally{loading=false;if(valid()){templateControls();form.querySelector('.primary').disabled=false;}}
 };
 forget.onclick=async()=>{
  if(busy||loading||!valid())return;loading=true;templateControls();
  try{await saveTemplate(null);if(!valid())return;stored=null;prepared=null;use.checked=false;status.textContent='Шаблон не обрано. Буде стандартна відомість.';}catch(error){if(valid())toast(error.message);}finally{loading=false;if(valid())templateControls();}
 };
 const threshold=()=>{const t=tests.find(t=>String(t.id)===form.elements.testId.value);form.elements.passingPercent.value=Number.isInteger(t?.passingPercent)?t.passingPercent:'';};
 form.elements.testId.addEventListener('change',threshold);threshold();
 form.elements.kind.addEventListener('change',()=>{
  if(busy)return;
  form.elements.scope.value=form.elements.kind.value==='retake'?'results':'roster';
  form.querySelector('#word-report-scope').textContent=form.elements.kind.value==='retake'?'Оберіть саме тест перездачі. Успішність і середній результат будуть лише за його роботами.':'Для кожного курсанта береться останній результат лише обраного тесту. Без результату — окрема позначка.';
 });
}
