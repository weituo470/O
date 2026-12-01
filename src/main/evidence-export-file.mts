import {randomUUID} from 'node:crypto';
import {closeSync,fsyncSync,linkSync,lstatSync,mkdirSync,openSync,realpathSync,unlinkSync,writeFileSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,resolve} from 'node:path';

const normalize=(p:string)=>process.platform==='win32'?p.toLowerCase():p;
const isLocal=(p:string)=>isAbsolute(p)&&!/^[/\\]{2}/u.test(p)&&!p.includes('\0');
function checkDir(p:string){
  if(!isLocal(p)||!lstatSync(p).isDirectory()||normalize(realpathSync(p))!==normalize(resolve(p)))
    throw Error('导出位置不是可核实的本机文件夹，未写入。');
}
/** Resolve only a main-process KnownFolder, never a path from a chat or renderer. */
export function defaultEvidenceDir(documents:string){
  checkDir(documents);
  const dir=join(documents,'O 证据导出');
  try{mkdirSync(dir,{mode:0o700});}catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;}
  checkDir(dir);return dir;
}
/** Publish only a finished, currently authorised image; no existing export is replaced. */
export function writeEvidencePng(baseDir:string,project:string,png:Buffer,validate:()=>boolean=()=>true){
  checkDir(baseDir);
  if(!Buffer.isBuffer(png)||png.length<45||png.length>128*1024*1024||png.readUInt32BE(0)!==0x89504e47||
    png.readUInt32BE(4)!==0x0d0a1a0a||png.toString('ascii',12,16)!=='IHDR'||png.toString('ascii',png.length-8,png.length-4)!=='IEND')
    throw Error('长图生成不完整，未保存。');
  const safe=Array.from(project.normalize('NFKC').replace(/[\\/:*?"<>|\p{Cc}\p{Cf}]/gu,'_').trim()).slice(0,48).join('')||'项目';
  const id=randomUUID(),d=new Date(),two=(n:number)=>String(n).padStart(2,'0'),
    stamp=d.getFullYear()+'-'+[d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes(),d.getSeconds()].map(two).join('-');
  const path=join(baseDir,'O-'+safe+'-回答与依据-'+stamp+'-'+id.slice(0,8)+'.png'),tmp=join(baseDir,'.O-'+id+'.tmp');
  if(dirname(path)!==resolve(baseDir)||basename(path).startsWith('.'))throw Error('无效的本机保存位置。');
  const check=()=>{if(!validate())throw Error('项目记录或读取权限已变化。没有保存旧图，请重新导出。');};
  check();const fd=openSync(tmp,'wx',0o600);
  try{
    try{writeFileSync(fd,png);fsyncSync(fd);}finally{closeSync(fd);}
    check();linkSync(tmp,path);
  }finally{unlinkSync(tmp);}
  return path;
}
