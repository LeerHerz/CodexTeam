// Hash local, owner-selected evidence. Neither local paths nor raw logs are
// attached to tickets. A run record is provenance for a *human or agent*
// decision, not an assertion that all acceptance criteria passed.
import {createHash,randomUUID} from 'node:crypto';
import {createReadStream,existsSync,lstatSync,realpathSync,readdirSync,openSync,closeSync,readSync} from 'node:fs';
import {resolve,join,relative,parse,isAbsolute,sep,extname} from 'node:path';
import {homedir} from 'node:os';
import {requireState as must,sharedText} from './board.mjs';

function local(file) {
  must(typeof file==='string'&&isAbsolute(file)&&!file.startsWith('\\\\')&&file!==parse(file).root&&existsSync(file),
    '本机运行环境、构建或证据文件缺失，请先恢复原件');
  const actual=realpathSync(file);
  must(!lstatSync(file).isSymbolicLink() && !actual.split(sep).some(x=>/^(\.ssh|\.codex|\.env|\.git|auth\.json|credentials|Windows)$/i.test(x)),
    '请选择独立构建和测试结果，不能使用系统目录或链接');
  return actual;
}
// MCP never supplies a local path. The desktop owner chooses one existing
// directory. Slot components come only from the current assigned task.
export function evidenceRoot(dir) {
  const actual=local(dir);
  must(relative(parse(actual).root,actual) && relative(homedir(),actual) && lstatSync(actual).isDirectory() &&
    !actual.startsWith('\\\\') && !existsSync(join(actual,'.git')) &&
    !actual.split(sep).some(x=>/^(?:Program Files(?: \(x86\))?|ProgramData|\.aws|\.azure|\.gnupg)$/i.test(x)),
    '请使用独立的本地证据目录，不能绑定磁盘、用户目录、仓库根或系统目录');
  return actual;
}
export function proofSlot(t){
  must(/^T-[A-F0-9]{12}$/.test(t?.id)&&Number.isSafeInteger(t.version)&&t.version>0,'任务编号或版本无效');
  return t.id+'/v'+t.version;
}
function inside(root,path){
  const actual=local(path);
  const distance=relative(root,actual);
  must(distance && !isAbsolute(distance) && distance!=='..' && !distance.startsWith('..'+sep) &&
    !relative(path,actual) && (lstatSync(actual).isDirectory()||lstatSync(actual).nlink===1),
    '专用目录中的证据必须为本机原文件，不允许使用链接');
  return actual;
}
export async function folderProof(store,dir,request,task) {
  must(dir,'请由本机主人在「配置本机授权」中指定构建证据目录');
  must(request?.confirmed===true,'须明确同意登记本次实测证据');
  try{
    const root=evidenceRoot(dir);
    must(!relative(root,dir),'证据目录发生变化，请重新授权');
    let path=root;
    for(const entry of proofSlot(task).split('/'))path=inside(root,join(path,entry));
    const files=readdirSync(path);
    const choose=(pattern,hint,optional=false)=>{
      const matches=files.filter(n=>pattern.test(n));
      if(optional&&!matches.length)return;
      must(matches.length===1,hint);
      return inside(root,join(path,matches[0]));
    };
    const build=inside(root,join(path,'build'));
    must(lstatSync(build).isDirectory(),'请把完整构建放入当前版本的 build 子目录');
    const log=choose(/^run\.(?:log|json|txt|jsonl)$/i,'当前版本目录须有一份独立的 run.log 或 run.json 等日志');
    const screen=choose(/^screen\.(?:png|jpe?g|mp4|webm|gif)$/i,'请仅保留一份 screen 截图或录屏',true);
    const {environment,steps,exitCode}=request;
    return await recordProof(store,{environment,steps,exitCode,version:task.version,build,log,screen,confirmed:true},task,root);
  }catch(e){
    if(e.code&&['ENOENT','EACCES','EPERM','ENOTDIR','EBUSY','ELOOP'].includes(e.code))
      throw Error('专用证据目录缺失、不可读或已变化，请在本机检查本次构建目录');
    throw e;
  }
}
function screenHeader(file){
  const fd=openSync(file,'r'),buf=Buffer.alloc(32);
  let length;
  try{length=readSync(fd,buf,0,buf.length,0);}finally{closeSync(fd);}
  if(length<12)return false;
  switch(extname(file).toLowerCase()){
    case '.png':return buf.toString('hex',0,8)==='89504e470d0a1a0a'&&buf.toString('ascii',12,16)==='IHDR';
    case '.jpg':case '.jpeg':return buf.toString('hex',0,3)==='ffd8ff';
    case '.gif':return /^GIF8[79]a$/.test(buf.toString('ascii',0,6));
    case '.mp4':return buf.toString('ascii',4,8)==='ftyp';
    case '.webm':return buf.toString('hex',0,4)==='1a45dfa3';
    default:return false;
  }
}
async function hash(file,scope) {
  if(scope)inside(scope,file);
  const stat=lstatSync(file);
  must(!stat.isSymbolicLink()&&stat.isFile()&&stat.size<=2*1024**3,'构建含有目录链接或不支持的单个文件');
  const data=createHash('sha256');
  for await(const buf of createReadStream(file))data.update(buf);
  const end=lstatSync(file);
  if(scope)inside(scope,file);
  must(end.ino===stat.ino&&end.size===stat.size&&end.mtimeMs===stat.mtimeMs,'取证期间文件发生变化，请重新运行');
  return data.digest('hex');
}
export async function buildDigest(file,scope) {
  const root=local(file);
  if(scope)inside(scope,root);
  if(lstatSync(root).isFile())return {digest:await hash(root,scope),files:1};
  const source=[];
  function walk(dir,depth) {
    must(depth<=22,'构建目录过深');
    for(const entry of readdirSync(dir,{withFileTypes:true})){
      must(!entry.isSymbolicLink()&&!/^(?:\.env|\.git|\.ssh|\.codex|credentials|auth\.json)$/i.test(entry.name),'请勿选择源仓库、敏感目录或含链接的构建');
      const path=join(dir,entry.name);
      if(entry.isDirectory())walk(path,depth+1);
      else {
        source.push(relative(root,path).split(sep).join('/'));
        must(source.length<=35000,'请缩小范围至一个可运行的构建');
      }
    }
  }
  walk(root,0);
  must(source.length>0,'构建目录为空');
  const manifest=createHash('sha256');
  const ordered=source.sort();
  for(let i=0;i<ordered.length;i+=8){
    const files=ordered.slice(i,i+8);
    const hashes=await Promise.all(files.map(name=>hash(resolve(root,name),scope)));
    for(let n=0;n<files.length;n++)manifest.update(JSON.stringify([files[n],hashes[n]])+'\n');
  }
  return {digest:manifest.digest('hex'),files:source.length};
}
export async function recordProof(store,input,task,scope) {
  must(task?.kind==='build' && task.status==='queued' && task.local && input.confirmed===true && task.version===input.version,
    '仅能为本机当前待处理的构建登记证据');
  const {environment,steps,exitCode}=input;
  must(Number.isSafeInteger(exitCode),'请输入真实运行退出码');
  const log=local(input.log);
  must(/\.(log|txt|json|jsonl)$/i.test(log)&&lstatSync(log).size>0,'请选择非空的执行日志');
  const {digest,files}=await buildDigest(input.build,scope);
  const run={digest,logHash:await hash(log,scope),environment:sharedText(environment,180,'运行环境'),
    steps:sharedText(steps,600,'操作步骤'),exitCode};
  if(input.screen){
    const path=local(input.screen);
    if(scope)inside(scope,path);
    must(lstatSync(path).isFile()&&screenHeader(path),'截图或录屏的文件格式与内容不符');
    run.screenHash=await hash(path,scope);
  }
  if(task.stage==='review'){
    const original=task.events.findLast(e=>e.type==='done'&&e.ref===task.ref)?.run;
    must(original?.digest===digest,'本机拿到的构建与待验版本不一致');
    must(original.logHash!==run.logHash,'请提交独立复验的运行记录，不能复用交付方日志');
  }
  const id=randomUUID();
  const proof={id,task:task.id,version:task.version,at:new Date().toISOString(),files,run};
  store.set('proof:'+id,proof);
  return proof;
}
