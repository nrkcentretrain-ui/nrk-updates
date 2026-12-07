// Loaded only by an instructor's explicit Word export. No requests or timers.
import {zipReportParts} from './excel-report.js';

export const DOCX_MIME='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const id=v=>String(v??'');
const text=(v,max=200)=>String(v??'').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/gu,' ').trim().slice(0,max);
const xml=v=>String(v??'').replace(/[\p{Cc}\p{Cf}]/gu,' ').slice(0,3000).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
const number=(v,min,max)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const fmt=(v,digits=2)=>new Intl.NumberFormat('uk-UA',{maximumFractionDigits:digits}).format(v);
const fail=message=>{throw Error(message);};
function dateLabel(value){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(value||''))fail('Оберіть дату відомості.');
 const d=new Date(value+'T12:00:00Z');if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)fail('Некоректна дата відомості.');
 return value.slice(8,10)+'.'+value.slice(5,7)+'.'+value.slice(0,4);
}
function resultRow(r){
 const total=r.total,choice=r.choiceTotal??total,pending=r.gradingStatus==='pending_review';
 if(!Number.isInteger(total)||total<1||total>200||!Number.isInteger(choice)||choice<0||choice>total||!Number.isInteger(r.correct)||r.correct<0||r.correct>choice)fail('Один із результатів має некоректну кількість відповідей. Оновіть результати.');
 const earned=r.earnedPoints??r.correct,max=r.maxPoints??total;
 if(!number(max,1,20000)||!number(earned,0,max)||!Number.isFinite(Date.parse(r.completedAt)))fail('Не вдалося перевірити бали або дату завершеної роботи.');
 if(!pending&&(!Number.isInteger(r.score)||!number(r.score,0,100)||typeof r.passed!=='boolean'))fail('Не вдалося підтвердити підсумкову оцінку роботи.');
 if(!pending&&Math.round(earned*100/max)!==r.score)fail('Відсоток однієї роботи не відповідає збереженим балам. Оновіть результати перед експортом.');
 return {resultId:id(r.id),total,choice,correct:r.correct,wrong:choice-r.correct,earned,max,pending,score:pending?null:r.score,passed:pending?null:r.passed,completedAt:r.completedAt};
}

export function buildWordStatement(data,options){
 const actor=options.instructor;
 if(actor?.role!=='instructor'||data?.reportProtocol!==1||id(data.userId)!==id(actor.id))fail('Відомість доступна лише інструктору поточного акаунта.');
 if(!Array.isArray(data.groups)||!Array.isArray(data.tests)||!Array.isArray(data.cadets)||!Array.isArray(data.results)||!Number.isFinite(Date.parse(data.generatedAt)))fail('Сервер не підтвердив дані відомості.');
 const group=data.groups.find(g=>id(g.id)===id(options.groupId)),test=data.tests.find(t=>id(t.id)===id(options.testId));
 if(!group||!test)fail('Групу або тест більше не знайдено. Відкрийте відомість знову.');
 if(!['roster','results'].includes(options.scope)||!['exam','retake'].includes(options.kind))fail('Оберіть склад та вид відомості.');
 if(data.results.some(r=>id(r.testId)!==id(test.id)||r.groupName!==group.name)||data.cadets.some(u=>u.groupName!==group.name))fail('Сервер повернув дані іншої групи або тесту.');
 const roster=new Map(),latest=new Map();
 for(const u of data.cadets){
  if(u.role&&u.role!=='cadet'||!id(u.id))fail('Список містить некоректний обліковий запис.');
  if(roster.has(id(u.id)))fail('Курсант повторюється у списку групи.');
  roster.set(id(u.id),{userId:id(u.id),name:text(u.fullName||u.username,180),unit:text(u.militaryUnit,30),rank:text(u.militaryRank,40),historical:false});
 }
 for(const r of data.results){
  if(!id(r.userId)||!id(r.id))fail('Не вдалося визначити завершену роботу.');
  const validated=resultRow(r),previous=latest.get(id(r.userId));
  if(!previous||Date.parse(previous.completedAt)<Date.parse(r.completedAt)||Date.parse(previous.completedAt)===Date.parse(r.completedAt)&&previous.resultId.localeCompare(id(r.id))<0)latest.set(id(r.userId),validated);
  if(!roster.has(id(r.userId)))roster.set(id(r.userId),{userId:id(r.userId),name:text(r.userName,180),unit:text(r.militaryUnit,30),rank:text(r.militaryRank,40),historical:true});
 }
 const rows=[...roster.values()].filter(u=>options.scope==='roster'||latest.has(u.userId)).sort((a,b)=>a.name.localeCompare(b.name,'uk')||a.userId.localeCompare(b.userId)).map((u,i)=>({...u,no:i+1,result:latest.get(u.userId)||null}));
 if(!rows.length)fail(options.scope==='results'?'Немає збережених результатів обраного тесту.':'У відомості немає курсантів.');
 if(rows.length>500)fail('Відомість підтримує до 500 курсантів. Оберіть меншу групу.');
 if(rows.some(r=>!r.name))fail('Уточніть ПІБ курсантів перед експортом.');
 const graded=rows.flatMap(r=>r.result&&!r.result.pending?[r.result]:[]),finished=rows.filter(r=>r.result).length;
 const passed=graded.filter(r=>r.passed).length,pending=finished-graded.length,maxima=new Set(graded.map(r=>r.max));
 const commonMax=maxima.size===1?[...maxima][0]:null;
 const averagePercent=graded.length?graded.reduce((sum,r)=>sum+r.score,0)/graded.length:null;
 const averagePoints=graded.length&&commonMax?graded.reduce((sum,r)=>sum+r.earned,0)/graded.length:null;
 const ordered=graded.slice().sort((a,b)=>a.score-b.score||a.earned/a.max-b.earned/b.max||a.resultId.localeCompare(b.resultId));
 const threshold=options.passingPercent===''||options.passingPercent==null?null:Number(options.passingPercent);
 if(threshold!==null&&(!number(threshold,1,100)||graded.some(r=>(r.score>=threshold)!==r.passed)))fail('Прохідний поріг не узгоджується з підсумками робіт. Перевірте його перед експортом.');
 const totals=new Set(rows.flatMap(r=>r.result?[r.result.total]:[]));
 const date=dateLabel(options.date),summary={listed:rows.length,finished,missing:rows.length-finished,graded:graded.length,pending,passed,failed:graded.length-passed,success:graded.length?passed/graded.length*100:null,averagePercent,averagePoints,commonMax,highest:ordered.at(-1)||null,lowest:ordered[0]||null};
 return {date,isoDate:options.date,generatedAt:data.generatedAt,kind:options.kind,scope:options.scope,group:text(group.name,180),test:text(test.title,200),documentNo:text(options.documentNo,40),commission:text(options.commission||'НРК Комісія',200),subtitle:text(options.subtitle||'з теоретичної підготовки',160),chairRank:text(options.chairRank,80),chairName:text(options.chairName,160),memberRank:text(options.memberRank,80),memberName:text(options.memberName,160),threshold,questionCount:totals.size===1?[...totals][0]:totals.size===0&&Number.isInteger(options.questionCountHint)&&options.questionCountHint>=1&&options.questionCountHint<=200?options.questionCountHint:null,mixedQuestions:rows.some(r=>r.result&&r.result.choice<r.result.total),rows,summary};
}

export function wordSummaryLines(model){
 const s=model.summary,mark=r=>r?`${fmt(r.earned)}/${fmt(r.max)} (${fmt(r.score)} %) `:'—';
 const lines=[`За списком відомості — ${s.listed}; підтверджених результатів — ${s.finished}; без підтвердженого результату — ${s.missing}.`,
  `Склали — ${s.passed}; не склали — ${s.failed}; очікують перевірки — ${s.pending}. Успішність серед оцінених робіт — ${s.success===null?'—':fmt(s.success)+' %'}.`];
 lines.push(s.graded?`Середній результат оцінених робіт — ${s.averagePoints===null?fmt(s.averagePercent)+' %':fmt(s.averagePoints)+' із '+fmt(s.commonMax)+' ('+fmt(s.averagePercent)+' %)'}; оцінено ${s.graded} із ${s.finished} робіт.`:'Оцінених робіт немає; середній, найвищий і найнижчий результати не визначені.');
 if(s.graded)lines.push(`Найвищий результат — ${mark(s.highest).trim()}; найнижчий — ${mark(s.lowest).trim()}.`);
 return lines;
}

const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function run(value,{bold=false,size=22}={}){return `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/>${bold?'<w:b/>':''}<w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr><w:t xml:space="preserve">${xml(value)}</w:t></w:r>`;}
function paragraph(value,{align='left',bold=false,size=22,after=80,keep=false,before=0}={}){return `<w:p><w:pPr><w:jc w:val="${align}"/><w:spacing w:before="${before}" w:after="${after}" w:line="240" w:lineRule="auto"/>${keep?'<w:keepNext/>':''}<w:widowControl/></w:pPr>${run(value,{bold,size})}</w:p>`;}
const cell=(value,width,{bold=false,align='center'}={})=>`<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:vAlign w:val="center"/></w:tcPr>${paragraph(value,{bold,align,size:20,after:20})}</w:tc>`;
function table(model){
 const widths=[450,800,1000,4200,850,850,1100,1500,2400,1704];
 const headers=['№','В/ч','В/звання','ПІБ курсанта',model.mixedQuestions?'Прав. (вибір)':'Прав.',model.mixedQuestions?'Неправ. (вибір)':'Неправ.','Результат, %','Підсумок','Примітка','Підпис'];
 const borders=['top','left','bottom','right','insideH','insideV'].map(side=>`<w:${side} w:val="single" w:sz="4" w:color="000000"/>`).join('');
 const tr=(values,header=false)=>`<w:tr><w:trPr>${header?'<w:tblHeader/>':''}<w:cantSplit/></w:trPr>${values.map((v,i)=>cell(v,widths[i],{bold:header,align:i===3||i===8?'left':'center'})).join('')}</w:tr>`;
 return `<w:tbl><w:tblPr><w:tblW w:w="14854" w:type="dxa"/><w:jc w:val="center"/><w:tblLayout w:type="fixed"/><w:tblBorders>${borders}</w:tblBorders><w:tblCellMar><w:top w:w="45" w:type="dxa"/><w:left w:w="55" w:type="dxa"/><w:bottom w:w="45" w:type="dxa"/><w:right w:w="55" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map(w=>`<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${tr(headers,true)}${model.rows.map(row=>{
  const r=row.result,status=!r?'Немає результату':r.pending?'На перевірці':r.passed?'Складено':'Не складено';
  const note=[row.historical?'Збережена робота; курсант відсутній у поточному списку групи':'',r&&model.mixedQuestions?`${fmt(r.earned)}/${fmt(r.max)} балів`:''].filter(Boolean).join('. ');
  return tr([row.no,row.unit,row.rank,row.name,r&&r.choice?r.correct:'—',r&&r.choice?r.wrong:'—',r&&!r.pending?fmt(r.score)+' %':'—',status,note,'']);
 }).join('')}</w:tbl>`;
}
function signature(rank,name,role){return paragraph(role,{bold:true,before:180,keep:true})+paragraph(`${rank||'____________________'}     ____________________     ${name||'____________________________'}`,{keep:true})+paragraph('                                                    (підпис)',{size:18,after:100});}
export function wordStatementParts(model){
 const s=model.summary,lines=wordSummaryLines(model);
 const extra=model.mixedQuestions?'Кількість правильних і неправильних відповідей наведено лише для питань із вибором. Підсумковий відсоток враховує бали за всі питання.':'Відсотки відповідають збереженим оцінкам; середній відсоток обчислено за оціненими роботами.';
 const body=paragraph('ЕКЗАМЕНАЦІЙНА ВІДОМІСТЬ № '+(model.documentNo||'______'),{align:'center',bold:true,size:28,keep:true})+
  (model.kind==='retake'?paragraph('ПЕРЕЗДАЧА',{align:'center',bold:true,keep:true}):'')+paragraph(model.subtitle,{align:'center',bold:true,keep:true})+
  paragraph(`${model.commission} · Навчальна група: ${model.group} · Дата: ${model.date}`,{align:'center',size:20,keep:true})+
  paragraph(`Іспит: ${model.test}${model.questionCount?' · Питань: '+model.questionCount:''}${model.threshold!==null?' · Прохідний поріг: '+fmt(model.threshold)+' %':''}`,{align:'center',size:20,after:160,keep:true})+
  table(model)+paragraph('ПІДСУМКИ ТА РІШЕННЯ КОМІСІЇ',{align:'center',bold:true,size:24,before:240,after:160,keep:true})+
  lines.map(line=>paragraph(line,{keep:true})).join('')+
  paragraph('Відсутність підтвердженого результату не є оцінкою «не склав» або відміткою про відсутність. '+extra,{size:18,after:100,keep:true})+
  signature(model.chairRank,model.chairName,'Голова комісії')+signature(model.memberRank,model.memberName,'Член комісії / інструктор')+
  paragraph('Сформовано за останнім збереженим результатом кожного курсанта для обраного тесту. В/ч, звання та підписи за потреби заповнюються у Word.',{size:18,after:0})+
  `<w:sectPr><w:footerReference w:type="default" r:id="rFooter"/><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="850" w:right="850" w:bottom="850" w:left="1134" w:header="300" w:footer="400" w:gutter="0"/></w:sectPr>`;
 const ns=`xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`;
 const parts=[
  {name:'[Content_Types].xml',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/footer.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>'},
  {name:'_rels/.rels',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rDoc" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rCore" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>'},
  {name:'word/document.xml',data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${ns}><w:body>${body}</w:body></w:document>`},
  {name:'word/_rels/document.xml.rels',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer.xml"/></Relationships>'},
  {name:'word/footer.xml',data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${ns}><w:p><w:pPr><w:jc w:val="right"/></w:pPr>${run('Сторінка ',{size:18})}<w:fldSimple w:instr="PAGE"/>${run(' із ',{size:18})}<w:fldSimple w:instr="NUMPAGES"/></w:p></w:ftr>`},
  {name:'docProps/core.xml',data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(model.kind==='retake'?'Відомість перездачі':'Екзаменаційна відомість')}</dc:title><dc:creator>НРК Комісія</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${xml(model.generatedAt)}</dcterms:created></cp:coreProperties>`}
 ];
 if(parts.reduce((n,p)=>n+p.data.length,0)>8*1024*1024||s.listed>500)fail('Відомість надто велика. Оберіть менший список.');
 return parts;
}
export const wordStatementBytes=model=>zipReportParts(wordStatementParts(model));
export function wordStatementFilename(model){const name=text(model.group,60).replace(/[<>:"/\\|?*]/g,' ').replace(/[. ]+$/,'').trim()||'Група';return `Відомість${model.kind==='retake'?'-перездача':''}_${name}_${model.isoDate}.docx`;}
