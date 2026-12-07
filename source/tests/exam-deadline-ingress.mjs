// The real HTTP entry point and exam handlers on isolated Sheets and a fake clock.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {payload} from '../web/core.js';

const {api, context, credential, instructorToken, lock} = await import('./fixtures/server_model.mjs');
let now = Date.now();
context.Date = class extends Date {
  constructor(...args) { super(...(args.length ? args : [now])); }
  static now() { return now; }
};

const group = api('POST', '/api/instructor/groups', instructorToken, {name:'Синтетична група дедлайну'}).group;
const test = api('POST', '/api/instructor/tests', instructorToken, {
  title:'Іспит — перевірка дедлайну', mode:'exam', durationMinutes:1,
  description:'[[LK-RANDOM:N]]', published:true,
  questions:Array.from({length:50}, (_, i) => ({text:`Запитання ${i + 1}`,
    answers:[{text:'Правильно',isCorrect:true},{text:'Інший варіант',isCorrect:false}]}))
}).test;
const answers = Object.fromEntries(test.questions.map(q => [q.id, q.answers[0].id]));
const credentials = credential('synthetic-deadline-password');
let serial = 0;

function exam(owner, action, body, envelope = {}) {
  const request = payload('POST', `/api/exam-session/${action}`, owner.token,
    {examPauseProtocol:1, examSyncProtocol:1, ...body});
  const reply = JSON.parse(context.doPost({postData:{contents:JSON.stringify({...request, ...envelope})}}).text);
  if (!reply.ok) throw Object.assign(Error(reply.error), {code:reply.code});
  return reply;
}

function start() {
  const n = ++serial;
  const owner = api('POST', '/api/register', '', {fullName:`Синтетичний курсант ${n}`,
    username:`deadline-cadet-${n}`, groupId:group.id, ...credentials});
  const deviceId = randomUUID();
  const {document} = exam(owner, 'start', {testId:test.id, deviceId, requestId:randomUUID()});
  return {owner, deviceId, document};
}

function checkpoint({deviceId, document}, selected = answers) {
  return {
    deviceId, submissionId:document.value.submissionId, expectedRevision:document.revision,
    fence:document.value.fence, pauseRevision:document.value.pauseRevision,
    requestId:randomUUID(), checkpoint:{answers:selected,index:49,exitCount:0}
  };
}

function afterLockWait(delay, run, beforeAcquire = () => {}) {
  const tryLock = lock.tryLock;
  let delayed = false;
  lock.tryLock = function (...args) {
    if (!delayed) {
      delayed = true;
      now += delay;
      beforeAcquire();
    }
    return tryLock.apply(this, args);
  };
  try { return run(); }
  finally { lock.tryLock = tryLock; assert.equal(delayed,true); }
}

const timely = start();
const finish = checkpoint(timely);
now = timely.document.value.deadline - 1250;
const receivedAt = now;
// Model a dropped reply by reading the durable result only on replay.
afterLockWait(1750, () => exam(timely.owner, 'finish', finish));
const replay = exam(timely.owner, 'finish', finish);
const saved = replay.completion.result;
assert.equal(saved.correct,50);
assert.equal(saved.durationSeconds,59);
assert.equal(replay.document.value.finishedAt,receivedAt);
assert.deepEqual(JSON.parse(context.resultRecordById_(saved.id).row[13]),answers);
assert.equal(api('GET','/api/my-results',timely.owner.token).results.length,1);
console.log('PASS 50 timely answers survive a 1750 ms lock wait and replay records one result');

for (const lateMs of [0,1]) {
  const attempt = start();
  const cutoff = attempt.document.value.deadline;
  now = cutoff + lateMs;
  const late = exam(attempt.owner,'finish',{...checkpoint(attempt),receivedAt:cutoff-1000},
    {receivedAt:cutoff-1000});
  assert.equal(late.completion.result.correct,0);
  assert.equal(late.document.value.finishedAt,cutoff);
}
console.log('PASS the deadline is exclusive and client timing fields cannot admit late changes');

const autosave = start();
const save = checkpoint(autosave);
now = autosave.document.value.deadline - 500;
afterLockWait(750, () => exam(autosave.owner,'save',save));
const read = api('GET','/api/exam-session',autosave.owner.token,{examPauseProtocol:1}).document;
assert.deepEqual(read.value.answers,answers);
const expired = exam(autosave.owner,'finish',checkpoint({...autosave,document:read},{}));
assert.equal(expired.completion.result.correct,50);
console.log('PASS a timely autosave survives the lock wait and a late finish uses those saved answers');

const stale = start();
const staleFinish = checkpoint(stale);
exam(stale.owner,'save',checkpoint(stale,{}));
now = stale.document.value.deadline - 500;
assert.throws(() => afterLockWait(750, () => exam(stale.owner,'finish',staleFinish)),
  e => e.code==='REVISION_CONFLICT');
assert.equal(api('GET','/api/my-results',stale.owner.token).results.length,0);
console.log('PASS a timely but stale checkpoint still requires the current revision');

const moved = start();
const oldOwner = checkpoint(moved);
exam(moved.owner,'claim',{...oldOwner,deviceId:randomUUID(),requestId:randomUUID()});
now = moved.document.value.deadline - 500;
assert.throws(() => afterLockWait(750, () => exam(moved.owner,'finish',oldOwner)),
  e => e.code==='EXAM_TAKEN');
assert.equal(api('GET','/api/my-results',moved.owner.token).results.length,0);
console.log('PASS a timely request from the previous owner cannot overwrite a transferred exam');

const paused = start();
const cutoff = paused.document.value.deadline;
now = cutoff - 500;
const pause = afterLockWait(750, () => exam(paused.owner,'finish',checkpoint(paused)), () => {
  // Simulate a pause the instructor committed while the cadet waited for the lock.
  context.sheet_('examPauses').appendRow([randomUUID(),String(group.id),cutoff-250,'',1,randomUUID(),'synthetic-instructor','','']);
});
assert.equal(pause.document.checkpointAccepted,false);
assert.equal(pause.document.value.pausedAt,cutoff-250);
assert.equal(pause.completion,undefined);
console.log('PASS a group pause committed while waiting still prevents finishing');
