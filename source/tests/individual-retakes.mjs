import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as C from '../web/core.js';
import {createExamSession} from '../web/exam-session.js';

process.env.LITAKOVA_SERVER_SOURCE = new URL('../Code.gs', import.meta.url).pathname;
const {api, context, credential, instructorToken, spreadsheet, regressionTest, regressionBody} =
 await import('./fixtures/server_model.mjs');

const checks = [];
async function check(name, run) {
 await run();
 checks.push(name);
 console.log('PASS ' + name);
}
const rejected = (run, ...codes) => assert.throws(run, e => codes.includes(e.code));
const group = api('POST', '/api/instructor/groups', instructorToken, {name:'Група для перескладання'}).group;
const group2 = api('POST', '/api/instructor/groups', instructorToken, {name:'Інша група перескладання'}).group;
const cadet = (username, groupId = group.id) => api('POST', '/api/register', '', {
 username, groupId, fullName:'Бондар Синтетичний Курсант', ...credential('Only-for-synthetic-retake!')
});
const selected = cadet('individual_retake_selected');
const namesake = cadet('individual_retake_namesake');
const outsider = cadet('individual_retake_other_group', group2.id);
const id = value => String(value);
const tests = token => api('GET', '/api/tests', token).tests;
const myResults = token => api('GET', '/api/my-results', token).results;
const hasTest = (token, testId) => tests(token).some(t => id(t.id) === id(testId));
const source = regressionTest('Індивідуальне перескладання тренування');
const sourcePath = '/api/instructor/tests/' + source.id + '/individual-retake';
const startTraining = (testId, token, body) => api('POST', '/api/tests/' + testId + '/start', token, body);
const issue = (testId, user, requestId = crypto.randomUUID(), token = instructorToken) =>
 api('POST', '/api/instructor/tests/' + testId + '/individual-retake', token, {userId:id(user.id), requestId});
const firstBody = regressionBody(source, 'original-before-individual-retake');
firstBody.answers.forEach(answer => { answer.answerId = '0'; });
const originalResult = api('POST', '/api/results', selected.token, firstBody).result;
const originalRow = JSON.stringify(spreadsheet.getSheetByName('_Тести').rows.find(r => id(r[0]) === id(source.id)));
let assigned, requestId, originalCatalog;

await check('Only an instructor can grant a retake to an active account with a completed attempt', () => {
 const rows = spreadsheet.getSheetByName('_Тести').rows.length;
 rejected(() => issue(source.id, selected.user, crypto.randomUUID(), selected.token), 'FORBIDDEN');
 rejected(() => issue(source.id, selected.user, crypto.randomUUID(), ''), 'SESSION_EXPIRED');
 rejected(() => issue(source.id, namesake.user), 'RESULT_NOT_FOUND');
 rejected(() => api('POST', sourcePath, instructorToken, {
  userId:selected.user.fullName, requestId:crypto.randomUUID()
 }), 'BAD_REQUEST');
 assert.equal(spreadsheet.getSheetByName('_Тести').rows.length, rows);
});

await check('Grant uses exact user ID and leaves the original publication and score intact', () => {
 originalCatalog = tests(instructorToken).find(t => id(t.id) === id(source.id));
 requestId = crypto.randomUUID();
 const reply = issue(source.id, selected.user, requestId);
 assert.equal(reply.individualRetakeProtocol, 1);
 assert.equal(reply.requestId, requestId);
 assigned = reply.test;
 assert.notEqual(id(assigned.id), id(source.id));
 assert.match(assigned.title, /перескладання/i);
 assert.equal(id(assigned.individualRetake.userId), id(selected.user.id));
 assert.equal(id(assigned.individualRetake.sourceTestId), id(source.id));
 assert.equal(id(assigned.individualRetake.sourceResultId), id(originalResult.id));
 assert.equal(assigned.questionCount, source.questions.length);
 assert.equal(assigned.passingPercent, source.passingPercent);
 assert.deepEqual(tests(instructorToken).find(t => id(t.id) === id(source.id)), originalCatalog);
 assert.equal(JSON.stringify(spreadsheet.getSheetByName('_Тести').rows.find(r => id(r[0]) === id(source.id))), originalRow);
 assert.equal(myResults(selected.token).find(r => id(r.id) === id(originalResult.id)).score, originalResult.score);
 assert.equal(hasTest(selected.token, assigned.id), true);
 assert.equal(hasTest(namesake.token, assigned.id), false);
 assert.equal(hasTest(outsider.token, assigned.id), false);
});

await check('A repeated grant or lost acknowledgement still leaves exactly one assigned copy', () => {
 const rows = spreadsheet.getSheetByName('_Тести').rows.length;
 const replay = issue(source.id, selected.user, requestId);
 const otherClick = issue(source.id, selected.user);
 assert.equal(id(replay.test.id), id(assigned.id));
 assert.equal(id(otherClick.test.id), id(assigned.id));
 assert.equal(spreadsheet.getSheetByName('_Тести').rows.length, rows);
});

await check('Private test stays unavailable to namesakes by catalog, details, start and result paths', () => {
 const invalidStart = {submissionId:'pc-other-account-individual-retake'};
 for (const {token} of [namesake, outsider]) {
  rejected(() => api('GET', '/api/tests/' + assigned.id, token), 'FORBIDDEN', 'TEST_NOT_FOUND');
  rejected(() => startTraining(assigned.id, token, invalidStart), 'FORBIDDEN', 'TEST_NOT_FOUND');
  rejected(() => api('POST', '/api/results', token, {
   testId:assigned.id, submissionId:invalidStart.submissionId, answers:[]
  }), 'FORBIDDEN', 'TEST_NOT_FOUND');
 }
});

await check('A private copy cannot be republished or converted to a group assignment', () => {
 const body = {...source, id:0, requestId:crypto.randomUUID(), individualRetake:assigned.individualRetake};
 rejected(() => api('POST', '/api/instructor/tests', instructorToken, body), 'BAD_REQUEST', 'RETAKES_DISABLED', 'BAD_TEST');
 rejected(() => api('POST', '/api/instructor/tests/' + assigned.id + '/replace', instructorToken, {
  ...source, requestId:crypto.randomUUID()
 }), 'FORBIDDEN', 'RETAKES_DISABLED', 'TEST_NOT_FOUND', 'BAD_TEST');
 rejected(() => api('POST', '/api/instructor/tests/assign', instructorToken, {
  tests:[{testId:assigned.id,expectedDescription:assigned.description}],groupIds:[group.id]
 }), 'FORBIDDEN', 'RETAKES_DISABLED', 'TEST_NOT_FOUND', 'BAD_TEST');
 assert.equal(hasTest(namesake.token, assigned.id), false);
});

await check('An incomplete private marker cannot expose a copy as a shared test', () => {
 const row = spreadsheet.getSheetByName('_Тести').rows.find(r => id(r[0]) === id(assigned.id));
 const description = row[2];
 row[2] = String(description).replace(/\[\[LK-RETRY:[^\]]*\]\]\n?/, '');
 try {
  for (const {token} of [selected,namesake,outsider]) {
   assert.equal(hasTest(token, assigned.id), false);
   rejected(() => api('GET', '/api/tests/' + assigned.id, token), 'RETAKES_DISABLED');
  }
 } finally {
  row[2] = description;
 }
 assert.equal(hasTest(selected.token, assigned.id), true);
});

await check('One retake can be resumed and submitted with the normal permit and unchanged first result', () => {
 const submissionId = 'pc-authorized-individual-retake';
 const start = startTraining(assigned.id, selected.token, {submissionId});
 assert.ok(start.startPermit);
 assert.equal(id(start.test.individualRetake.userId), id(selected.user.id));
 assert.ok(start.test.questions.every(q => q.answers.every(a => !('isCorrect' in a))));
 const resumed = startTraining(assigned.id, selected.token, {
  submissionId, startPermit:start.startPermit, resumeProtocol:1
 });
 assert.equal(resumed.startPermit, start.startPermit);
 const gradedTest = api('GET', '/api/tests/' + assigned.id, instructorToken).test;
 const body = {...regressionBody(gradedTest, submissionId), startPermit:start.startPermit};
 const finished = api('POST', '/api/results', selected.token, body);
 assert.equal(finished.result.individualRetake, true);
 assert.notEqual(id(finished.result.id), id(originalResult.id));
 assert.equal(id(api('POST', '/api/results', selected.token, body).result.id), id(finished.result.id));
 rejected(() => startTraining(assigned.id, selected.token, {submissionId:'pc-individual-retake-second'}), 'ALREADY_COMPLETED');
 rejected(() => startTraining(source.id, selected.token, {submissionId:'pc-original-not-reopened'}), 'ALREADY_COMPLETED');
 const history = myResults(selected.token);
 assert.equal(history.find(r => id(r.id) === id(originalResult.id)).score, originalResult.score);
 assert.equal(history.find(r => id(r.id) === id(finished.result.id)).individualRetake, true);
});

await check('Individual Excel export includes the recipient and the retake, while full history keeps both results', () => {
 const path = '/api/instructor/reports/results';
 const report = api('GET', path, instructorToken, {testId:id(assigned.id)});
 assert.equal(report.selectedTestId, id(assigned.id));
 assert.deepEqual(report.cadets.map(u => id(u.id)), [id(selected.user.id)]);
 assert.equal(report.tests[0].individualRetake.userId, id(selected.user.id));
 assert.equal(report.results.length, 1);
 assert.equal(report.results[0].individualRetake, true);
 const full = api('GET', path, instructorToken);
 assert.ok(full.results.some(r => id(r.id) === id(originalResult.id)));
 assert.ok(full.results.some(r => id(r.testId) === id(assigned.id) && r.individualRetake === true));
});

await check('An authorized exam retake inherits the fixed timer; closing blocks new starts for that copy', async () => {
 const original = api('POST', '/api/instructor/tests', instructorToken, {
  ...source, title:'Іспит для індивідуального перескладання', mode:'exam', durationMinutes:12
 }).test;
 const account = {run:null,results:[]};
 const current = {token:selected.token,user:selected.user};
 const completions = [];
 const control = createExamSession({
  session:() => current, account:() => account, deviceId:() => 'pc-individual-retake-exam',
  rpc:async (method,path,body,token) => api(method,path,token,body),
  persist:async () => {}, now:() => 10000, completed:async done => completions.push(done)
 });
 await control.start(original.id);
 await control.finish();
 assert.ok(completions[0].result.id);
 const {test:copy} = issue(original.id, selected.user);
 const setOpen = open => {
  const path = '/api/instructor/tests/' + copy.id + '/access';
  const {test} = api('GET', path, instructorToken);
  return api('POST', path, instructorToken, {expectedRevision:test.access.revision, scope:'all', open});
 };
 setOpen(false);
 await assert.rejects(() => control.start(copy.id), e => e.code === 'TEST_CLOSED');
 assert.equal(hasTest(namesake.token, copy.id), false);
 setOpen(true);
 rejected(() => api('POST', '/api/exam-session/start', namesake.token, {
  deviceId:'not-authorized-device', requestId:crypto.randomUUID(), testId:copy.id
 }), 'FORBIDDEN', 'TEST_NOT_FOUND');
 await control.start(copy.id);
 assert.equal(account.run.deadline - account.run.startedAt, 12 * 60000);
 setOpen(false);
 await control.finish();
 assert.equal(completions[1].result.individualRetake, true);
 assert.equal(id(completions[1].result.testId), id(copy.id));
 assert.ok(context.getTestById_(original.id).published);
 assert.equal(myResults(selected.token).filter(r => [id(copy.id),id(original.id)].includes(id(r.testId))).length, 2);
});

const report = {status:'passed',passed:checks.length,checks,productionRequests:0};
fs.mkdirSync(new URL('../verification/', import.meta.url), {recursive:true});
fs.writeFileSync(new URL('../verification/individual-retakes.json', import.meta.url), JSON.stringify(report,null,2) + '\n');
console.log(JSON.stringify(report));
