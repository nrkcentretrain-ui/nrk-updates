import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as C from '../web/core.js';
const {context,api,credential,instructorToken,regressionTest,regressionBody}=await import('./fixtures/server_model.mjs');
const book=context.publicResultsSpreadsheet_(false),source=context.publicResultsSheet_();
const props=context.PropertiesService.getScriptProperties();
const group=api('POST','/api/instructor/groups',instructorToken,{name:'Загальні результати'}).group;
const cadet=api('POST','/api/register','',{username:'combined-sheet-cadet',fullName:'Синтетичний Курсант',groupId:group.id,...credential('synthetic-combined-results')});
const first=regressionTest('Однакова назва');
const projection=book.insertSheet('Тест · Однакова назва · '+first.id);
const index=book.insertSheet('Результати за тестами');
const rating=book.insertSheet('Рейтинг');
projection.hideSheet();
index.hideSheet();
const formula='=IFNA(FILTER(\'Результати курсантів\'!A2:O,\'Результати курсантів\'!AF2:AF="'+first.id+'"),"")';
projection.getRange(2,1).setFormula(formula);
rating.getRange(1,1).setValue('Наявний рейтинг');
source.insertColumnsAfter(source.getMaxColumns(),32-source.getMaxColumns());
const actualTestColumn=source.rows[0].indexOf('_ID тесту')+1;
assert.ok(actualTestColumn);
source.moveColumns(source.getRange(1,actualTestColumn,source.getMaxRows(),1),32);
context.publicLayouts_=[];
props.setProperty('LK_TEST_RESULT_SHEETS_ARMED_V1','1');
props.setProperty('LK_TEST_RESULT_SHEETS_DONE_V1',book.getId()+':0');
const binding='LK_TEST_RESULT_TAB_V1_'+book.getId()+'_'+context.sha256Hex_('@index').slice(0,32);
props.setProperty(binding,JSON.stringify({v:1,testId:'@index',name:index.getName(),sheetId:index.getSheetId(),ready:true,capacity:1000}));

function request(method,path,token='',body={}){
 const reply=JSON.parse(context.doPost({postData:{contents:JSON.stringify(C.payload(method,path,token,body))}}).text);
 assert.equal(reply.ok,true,reply.error);
 return reply;
}
const combined=book.getUrl().split('#')[0]+'#gid='+source.getSheetId();
assert.equal(request('GET','/api/instructor/results-sheet',instructorToken).url,combined);
assert.equal(request('GET','/api/instructor/dashboard',instructorToken).resultsSheetUrl,combined);
const second=regressionTest('Однакова назва');
const publicCount=book.getSheets().length;
request('GET','/api/groups','',{initializeReports:true});
const results=[first,second].map((test,i)=>request('POST','/api/results',cadet.token,regressionBody(test,'combined-'+i)).result);
context.CacheService.getScriptCache().remove('LK_ATTEMPT_TRAFFIC_V1');
for(let i=0;i<20;i++){
 const status=request('GET','/api/public-table-sync',instructorToken).publicTableSync;
 if(status?.pendingCount===0)break;
}
assert.equal(request('GET','/api/instructor/results-sheet',instructorToken).url,combined);
for(const entry of results){
 const idColumn=source.rows[0].indexOf('_ID результату');
 const row=source.rows.find(row=>String(row[idColumn])===String(entry.id));
 assert.ok(row);
 assert.equal(row[31],String(entry.testId));
}
assert.equal(book.getSheets().length,publicCount);
assert.equal(source.isSheetHidden(),false);
assert.equal(projection.isSheetHidden(),true);
assert.equal(index.isSheetHidden(),true);
assert.equal(rating.isSheetHidden(),false);
assert.equal(projection.formulas.get('2:1'),formula);
assert.equal(rating.getRange(1,1).getValue(),'Наявний рейтинг');
const health=JSON.parse(context.doGet().text);
assert.equal(health.formattedResultsReady,true);
assert.notEqual(health.perTestResults,true);
const report={status:'passed',checks:['Instructor opens the combined results tab despite legacy index bindings','New results use the combined table and retain their actual test IDs','Initialization and test revisions preserve existing hidden views, formulas and ranking'],productionRequests:0};
console.log(JSON.stringify(report));
fs.writeFileSync(new URL('../verification/test-result-sheets.json',import.meta.url),JSON.stringify(report,null,2)+'\n');
