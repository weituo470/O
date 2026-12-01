// Opt-in local acceptance from the same resolver, ledger, document and PNG writer as O.
// No connection to a running O process; no foreground, desktop capture, model, or network.
import {app} from 'electron';
import {mkdtempSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {replayProjectEvidence} from './replay-project-evidence.mjs';
import {buildEvidenceExport} from '../dist/desktop/shared/evidence-export.js';
import {renderEvidencePng} from '../dist/desktop/main/evidence-png.mjs';
import {writeEvidencePng} from '../dist/desktop/main/evidence-export-file.mjs';
const inputs=process.argv.slice(2);
if(process.platform!=='win32'||inputs.length!==2||inputs[0]!=='--read-only-project'||!inputs[1])throw Error('Expected Windows Electron --read-only-project <project-name>.');
const project=inputs[1],home=app.getPath('appData'),desktop=app.getPath('desktop'),documents=app.getPath('documents');
const tmp=mkdtempSync(join(tmpdir(),'o-evidence-acceptance-'));app.setPath('userData',tmp);app.setPath('sessionData',tmp);
app.commandLine.appendSwitch('disable-background-networking');
app.on('window-all-closed',()=>{});
async function run(){
 await app.whenReady();
 const result=await replayProjectEvidence({dataDir:join(home,'ALL'),desktop,documents,project,consume:async({view,report,validate})=>{
  const doc=buildEvidenceExport(view),png=await renderEvidencePng(doc);
  const base=fileURLToPath(new URL('../.local/qa/project-evidence/',import.meta.url)).replace(/[\\/]$/u,'');mkdirSync(base,{recursive:true});
  const path=writeEvidencePng(base,doc.project,png,validate);
  return {...report,answer:doc.answer,image:path,width:png.readUInt32BE(16),height:png.readUInt32BE(20),bytes:png.length};
 }});
 console.log(JSON.stringify(result));app.quit();
}
void run().catch(e=>{console.error('未导出：'+String(e?.message??'核验失败').slice(0,240));app.exit(1);});
