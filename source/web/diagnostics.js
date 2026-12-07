// Explicit allowlist: no identities, addresses, credentials, answers or error text.
const count=v=>Number.isSafeInteger(v)&&v>=0?Math.min(v,1000000):0;
const stamp=v=>Number.isFinite(v)&&v>0&&Number.isFinite(new Date(v).getTime())?new Date(v).toISOString():null;
export function diagnosticSnapshot({version,online,role,updatedAt,storage={},disk={},journal={},pending=[],recoveries=[],run=null,serverApiVersion=null}={}){
 return {diagnosticsProtocol:1,application:'НРК Комісія',version:/^\d+\.\d+\.\d+$/.test(version||'')?version:'unknown',createdAt:new Date().toISOString(),
  connection:{browserOnline:online===true,lastDataRefresh:stamp(updatedAt),serverApiVersion:Number.isInteger(serverApiVersion)?serverApiVersion:null},
  session:{role:['instructor','cadet'].includes(role)?role:'signed-out'},
  storage:{protected:storage.enabled===true,locked:storage.locked===true,recoveredCopies:count(storage.recoveredCopies),migrationWarning:!!storage.migrationWarning,savePending:disk.pending===true,saveError:!!disk.error,journalPending:count(journal.pending),journalError:!!journal.error},
  delivery:{pendingResults:Array.isArray(pending)?pending.length:0,failedResults:Array.isArray(pending)?pending.filter(x=>!!x.failure).length:0,recoveryItems:Array.isArray(recoveries)?recoveries.length:0},
  exam:{active:!!run,serverSession:run?.examProtocol===1,paused:!!run?.pause?.pausedAt||!!run?.pausedAt,interrupted:run?.interrupted===true}};
}
export function downloadDiagnostics(context,download){
 const snapshot=diagnosticSnapshot(context);
 download(JSON.stringify(snapshot,null,2),'NRK-diagnostics-'+snapshot.createdAt.slice(0,10)+'.json','application/json;charset=utf-8');
}
