// Opt-in acceptance probe, not part of the standard fixture suite. Boots the installed
// renderer with the existing ALL profile, without claiming shortcuts, sending a chat,
// exhibiting a window, answering questions or emitting any transcript/identifiers.
import {app} from 'electron';
import {readFileSync,realpathSync} from 'node:fs';
import {resolve,join,basename,relative,isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
const sleep=n=>new Promise(r=>setTimeout(r,n));
async function main(){
 if(process.argv[2]!=='--owner-approved'||!process.argv[3]||!process.env.APPDATA||!process.env.LOCALAPPDATA)throw Error('Requires --owner-approved and an installed ALL version directory.');
 const dir=realpathSync(process.argv[3]),base=realpathSync(join(process.env.LOCALAPPDATA,'Programs','ALL','versions')),part=relative(base,dir);
 if(isAbsolute(part)||part!==basename(part)||!/^ALL-\d+\.\d+\.\d+-win-(?:x64|arm64)-[\da-f]{10}$/u.test(part))throw Error('Not a managed release.');
 const code=join(dir,'resources','app'),pkg=JSON.parse(readFileSync(join(code,'package.json'),'utf8'));
 if(pkg.name!=='all-desktop')throw Error('Not ALL.');
 const {configureDesktop,startDesktop}=await import(pathToFileURL(join(code,'dist','desktop','main','desktop.mjs')).href);
 app.setName('ALL');configureDesktop(resolve(process.env.APPDATA,'ALL'));
 if(!app.requestSingleInstanceLock())throw Error('ALL already in use; not starting another learner.');
 const port={register:()=>false,unregister:()=>{}};
 const {win}=await startDesktop({show:false,shortcutPort:port,stewardShortcutPort:port});
 const read=()=>win.webContents.executeJavaScript(`(async()=>{
 const state=await window.allDesktop.steward({op:'state'});
 const card=document.querySelector('[aria-label="总管主动补问"]');
 return {enabled:state.learning.enabled,permitted:state.learning.permitted,unread:state.learning.unread,questionsEnabled:state.askEnabled,
  panelExpanded:document.querySelector('.steward-entry')?.getAttribute('aria-expanded')==='true',cardRendered:!!card?.getClientRects().length,
  questionFacet:card&&state.inquiry?.facet||null,hasReason:!!card?.querySelector('details summary'),memory:state.memory,version:${JSON.stringify(pkg.version)}};
 })()`);
 let s;for(let i=0;i<100;i++){s=await read();if(s.cardRendered||!s.enabled||!s.questionsEnabled)break;await sleep(300);}
 console.log('Installed acceptance:',JSON.stringify(s));if(!s.cardRendered)throw Error('Passive question was not visible in this run.');
}
main().then(()=>app.quit(),e=>{console.error(e.message);app.exit(1);});
