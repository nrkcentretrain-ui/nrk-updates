// Optional instructor template. All parsing, filling and storage stay on this PC.
import {readOfficeArchive} from './office-import.js';
export const WORD_TEMPLATE_MAX_BYTES=4*1024*1024;
const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main',XML='http://www.w3.org/XML/1998/namespace';
const fail=message=>{throw Error(message);};
const clean=v=>String(v??'').replace(/[\p{Cc}\p{Cf}]/gu,' ').replace(/\s+/gu,' ').trim();
const normal=v=>clean(v).toLocaleLowerCase('uk').replace(/[\s.,:%№]/gu,'');
const format=v=>new Intl.NumberFormat('uk-UA',{maximumFractionDigits:2}).format(v);
const all=(node,name)=>[...node.getElementsByTagNameNS(W,name)];
const direct=(node,name)=>[...node.children].filter(n=>n.namespaceURI===W&&n.localName===name);
const paragraphText=node=>all(node,'t').map(n=>n.textContent).join('');
const cellText=node=>all(node,'p').map(paragraphText).join(' ');
function xmlDocument(bytes){
 if(bytes.length>4*1024*1024)fail('Текст шаблону Word завеликий.');
 const encoding=bytes[0]===255&&bytes[1]===254?'utf-16le':bytes[0]===254&&bytes[1]===255?'utf-16be':'utf-8';
 const raw=new TextDecoder(encoding,{fatal:true}).decode(bytes);
 if(/<!DOCTYPE|<!ENTITY/i.test(raw))fail('Некоректна XML-структура шаблону Word.');
 const doc=new DOMParser().parseFromString(raw,'application/xml');
 if(doc.getElementsByTagName('parsererror').length||doc.getElementsByTagName('*').length>150000)fail('Пошкоджено XML шаблону Word.');
 const stack=[[doc.documentElement,0]];while(stack.length){const [node,depth]=stack.pop();if(depth>128)fail('Надто складна структура шаблону.');for(const child of node.children)stack.push([child,depth+1]);}
 return doc;
}
function bindings(doc){
 const body=all(doc,'body')[0];if(!body)fail('У шаблоні немає основного тексту Word.');
 const headers=['№','В/ч','В/звання','ПІБ курсанта','Прав.','Неправ.','Результат, %','Підсумок','Примітка','Підпис'].map(normal);
 const candidates=all(body,'tbl').filter(t=>{const row=direct(t,'tr')[0],cells=row?direct(row,'tc'):[];return cells.length===10&&cells.every((cell,i)=>normal(cellText(cell))===headers[i]);});
 if(candidates.length!==1)fail('У шаблоні потрібна одна таблиця відомості з 10 колонками: №, В/ч, В/звання, ПІБ, правильні, неправильні, %, підсумок, примітка, підпис.');
 const table=candidates[0],rows=direct(table,'tr');if(rows.length<2||direct(rows[1],'tc').length!==10)fail('Додайте до таблиці шаблону хоча б один рядок для курсанта.');
 const paragraphs=direct(body,'p'),find=expression=>{const found=paragraphs.filter(p=>expression.test(clean(paragraphText(p))));if(found.length!==1)fail('У шаблоні потрібні чотири окремі рядки підсумків: «За списком», «Склали», «Середній результат», «Найвищий результат».');return found[0];};
 const summary=[find(/^За списком/iu),find(/^Склали\s*[—–-]/iu),find(/^Середній результат/iu),find(/^Найвищий результат/iu)];
 const counts=paragraphs.map(paragraphText).join('\n').match(/Загальна кількість (?:питань|запитань)\s*[—–:=-]\s*(\d+)/iu);
 return {body,table,rows,paragraphs,summary,questionCount:counts?Number(counts[1]):null};
}
export async function readWordTemplate(input){
 const bytes=input instanceof Uint8Array?input:new Uint8Array(input);
 if(bytes.length>WORD_TEMPLATE_MAX_BYTES)fail('Шаблон завеликий. Максимум — 4 МБ.');
 const archive=await readOfficeArchive(bytes),parts=[];
 for(const name of archive.names()){
  if(/(?:vba|activex|^word\/embeddings\/|^_xmlsignatures\/)/i.test(name))fail('Оберіть звичайний шаблон .docx без макросів і вбудованих об’єктів.');
  const data=await archive.read(name);
  if(/\.(?:xml|rels)$/i.test(name)){
   const doc=xmlDocument(data);
   if([...doc.getElementsByTagName('*')].some(n=>n.localName==='Relationship'&&n.getAttribute('TargetMode')==='External'))fail('Шаблон має зовнішні посилання. Використайте локальний документ Word.');
   if(/macroEnabled|vbaProject|activeX/i.test(new TextDecoder().decode(data))||/\b(?:DDE(?:AUTO)?|INCLUDETEXT|INCLUDEPICTURE|DATABASE|LINK)\b/i.test(all(doc,'instrText').map(n=>n.textContent).join('')))fail('Шаблон містить непідтримуваний активний вміст.');
  }
  parts.push({name,data});
 }
 const main=parts.find(p=>p.name==='word/document.xml');if(!main||!archive.has('[Content_Types].xml'))fail('Оберіть шаблон у форматі .docx.');
 const doc=xmlDocument(main.data),map=bindings(doc);
 return {parts,document:doc,questionCount:map.questionCount};
}
function setParagraph(paragraph,value){
 const nodes=all(paragraph,'t');let first=nodes[0];
 if(!first){let run=direct(paragraph,'r')[0];if(!run){run=paragraph.ownerDocument.createElementNS(W,'w:r');paragraph.append(run);}first=paragraph.ownerDocument.createElementNS(W,'w:t');run.append(first);}
 first.textContent=String(value??'');first.setAttributeNS(XML,'xml:space','preserve');for(const node of nodes.slice(1))node.textContent='';
}
function setCell(cell,value){
 const paragraphs=direct(cell,'p');let first=paragraphs[0];if(!first){first=cell.ownerDocument.createElementNS(W,'w:p');cell.append(first);}
 setParagraph(first,value);for(const p of paragraphs.slice(1))p.remove();
}
export function templateSummaryLines(model,absentValue=0){
 const s=model.summary,absent=Number(absentValue);
 if(!Number.isSafeInteger(absent)||absent<0||absent>s.missing)fail('Кількість підтверджених відсутніх не може перевищувати кількість курсантів без результату.');
 const unresolved=s.missing-absent,maximum=s.commonMax??model.questionCount??0;
 const mark=r=>r?`${format(r.earned)}/${format(r.max)} (${format(r.score)} %)`:`0/${format(maximum)} (0 %)`;
 return [`За списком — ${s.listed}; складали іспит — ${s.finished}; відсутні — ${absent}.`+(unresolved?` Без підтвердженого результату — ${unresolved}.`:''),
  `Склали — ${s.passed}; не склали — ${s.failed}. Успішність групи — ${format(s.success??0)} %.`+(s.pending?` Очікують перевірки — ${s.pending}.`:''),
  `Середній результат — ${s.graded&&s.commonMax===null?format(s.averagePercent)+' %':format(s.averagePoints??0)+' із '+format(maximum)+' ('+format(s.averagePercent??0)+' %)'}.`+(!s.graded?' Оцінених робіт поки немає.':''),
  `Найвищий результат — ${mark(s.highest)}; найнижчий — ${mark(s.lowest)}.`];
}
export function fillWordTemplate(template,model,{absentCount=0}={}){
 const doc=template.document.cloneNode(true),map=bindings(doc),lines=templateSummaryLines(model,absentCount);
 checkWordTemplateQuestions(template,model.questionCount);
 for(const row of model.rows)if(row.result)checkWordTemplateQuestions(template,row.result.total);
 map.summary.forEach((paragraph,i)=>setParagraph(paragraph,lines[i]));
 for(const p of map.paragraphs){const text=clean(paragraphText(p));
  if(/^ЕКЗАМЕНАЦІЙНА ВІДОМІСТЬ\s*№/iu.test(text))setParagraph(p,'ЕКЗАМЕНАЦІЙНА ВІДОМІСТЬ № '+(model.documentNo||'____')+(model.kind==='retake'?' (перездача)':''));
  else if(/^До екзаменаційної відомості\s*№/iu.test(text))setParagraph(p,'До екзаменаційної відомості № '+(model.documentNo||'____'));
  else if(/^Навчальна група.*Дата іспиту/iu.test(text))setParagraph(p,`Навчальна група: ${model.group} · Дата іспиту: ${model.date}`);
 }
 const originals=map.rows.slice(1);for(const row of originals)row.remove();
 model.rows.forEach((row,index)=>{
  const copy=originals[Math.min(index,originals.length-1)].cloneNode(true),cells=direct(copy,'tc'),r=row.result;
  if(cells.length!==10)fail('Некоректний рядок таблиці шаблону.');
  const values=[row.no,row.unit,row.rank,row.name,r?.choice?r.correct:'',r?.choice?r.wrong:'',r&&!r.pending?format(r.score)+' %':'',!r?'Немає результату':r.pending?'На перевірці':r.passed?'Складено':'Не складено',[row.historical?'Збережена робота; поза поточним списком групи':'',model.mixedQuestions&&r?`${format(r.earned)}/${format(r.max)} балів`:''].filter(Boolean).join('. '),''];
  cells.forEach((cell,i)=>setCell(cell,values[i]));map.table.append(copy);
 });
 const main=new TextEncoder().encode(new XMLSerializer().serializeToString(doc));
 return zipWordTemplate(template.parts.map(p=>p.name==='word/document.xml'?{...p,data:main}:p));
}
export function checkWordTemplateQuestions(template,count){if(template.questionCount&&count&&template.questionCount!==count)fail(`У шаблоні зазначено ${template.questionCount} питань, а в обраному тесті — ${count}. Оберіть відповідний шаблон.`);}
// Binary parts (emblems, fonts, styles) are retained byte for byte.
function crc32(data){const table=crc32.table??=Uint32Array.from({length:256},(_,i)=>{for(let n=0;n<8;n++)i=i&1?0xedb88320^(i>>>1):i>>>1;return i>>>0;});let crc=0xffffffff;for(const b of data)crc=table[(crc^b)&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
export function zipWordTemplate(parts){
 const encode=new TextEncoder(),entries=parts.map(p=>({name:encode.encode(p.name),data:p.data instanceof Uint8Array?p.data:encode.encode(p.data)}));
 const size=entries.reduce((n,p)=>n+76+2*p.name.length+p.data.length,22);if(size>32*1024*1024||entries.length>512)fail('Сформована відомість завелика.');
 const bytes=new Uint8Array(size),view=new DataView(bytes.buffer),u16=(at,v)=>view.setUint16(at,v,true),u32=(at,v)=>view.setUint32(at,v,true);let pos=0;
 for(const entry of entries){entry.offset=pos;entry.crc=crc32(entry.data);u32(pos,0x04034b50);u16(pos+4,20);u16(pos+6,0x800);u16(pos+12,0x21);u32(pos+14,entry.crc);u32(pos+18,entry.data.length);u32(pos+22,entry.data.length);u16(pos+26,entry.name.length);bytes.set(entry.name,pos+30);bytes.set(entry.data,pos+30+entry.name.length);pos+=30+entry.name.length+entry.data.length;}
 const start=pos;for(const entry of entries){u32(pos,0x02014b50);u16(pos+4,20);u16(pos+6,20);u16(pos+8,0x800);u16(pos+14,0x21);u32(pos+16,entry.crc);u32(pos+20,entry.data.length);u32(pos+24,entry.data.length);u16(pos+28,entry.name.length);u32(pos+42,entry.offset);bytes.set(entry.name,pos+46);pos+=46+entry.name.length;}
 u32(pos,0x06054b50);u16(pos+8,entries.length);u16(pos+10,entries.length);u32(pos+12,pos-start);u32(pos+16,start);return bytes;
}
export function storeWordTemplate(bytes,name){
 if(bytes.length>WORD_TEMPLATE_MAX_BYTES)fail('Шаблон завеликий. Максимум — 4 МБ.');let raw='';for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
 return {protocol:1,name:clean(name).slice(0,180),base64:btoa(raw)};
}
export function restoreWordTemplate(value){
 if(value?.protocol!==1||typeof value.base64!=='string'||value.base64.length>Math.ceil(WORD_TEMPLATE_MAX_BYTES/3)*4||!/^[A-Za-z0-9+/]*={0,2}$/.test(value.base64))fail('Пошкоджено збережений шаблон Word. Оберіть файл ще раз.');
 const bytes=Uint8Array.from(atob(value.base64),c=>c.charCodeAt(0));if(bytes.length>WORD_TEMPLATE_MAX_BYTES)fail('Збережений шаблон завеликий.');return bytes;
}
