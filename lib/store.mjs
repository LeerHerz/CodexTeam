import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

export const members=['alpha','bravo','charlie'];
export const defaults=()=>({
  self:'alpha',project:'',repo:'',teamId:'',channelId:'',peers:{alpha:'',bravo:'',charlie:''},
  live:false,paused:false,autoAccept:false,autoPush:false,allowWrite:false,
  minRemaining:10,instructions:'',notifyThread:''
});

export function sanitize(value){
  return String(value??'').replace(/(?:xox[a-z]-|xapp-|sk-)[a-zA-Z0-9._-]+/ig,'[密钥已隐藏]')
    .replace(/(Bearer\s+)\S+/ig,'$1[隐藏]').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'');
}
export function line(s,n,name='内容'){
  if(typeof s!=='string'||!s.trim()||s.length>n) throw Error(name+'需要 1–'+n+' 个字符');
  return sanitize(s).trim();
}
export const opaque=()=>randomBytes(32).toString('hex');
export function winSecret(input,encrypt){
  if(!input) return '';
  if(process.platform!=='win32')throw Error('正式模式目前仅支持 Windows 用户密钥保护');
  const op=encrypt?'Protect':'Unprotect';
  const expr=encrypt?'[Text.Encoding]::UTF8.GetBytes($s)':'[Convert]::FromBase64String($s)';
  const out=encrypt?'[Convert]::ToBase64String($b)':'[Text.Encoding]::UTF8.GetString($b)';
  const code="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $s=[Console]::In.ReadToEnd(); $b=[Security.Cryptography.ProtectedData]::"+op+"(("+expr+"),$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write("+out+")";
  const r=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NonInteractive','-NoProfile','-Command',code],{input,encoding:'utf8',timeout:12000,windowsHide:true});
  if(r.status!==0||!r.stdout)throw Error('本机 Windows 用户无法处理密钥，请用原 Windows 用户运行');
  return r.stdout;
}

export class Store{
  constructor(dir){
    this.dir=dir;
    if(dir!==':memory:')mkdirSync(dir,{recursive:true,mode:0o700});
    this.db=new DatabaseSync(dir===':memory:'?dir:join(dir,'team.db'));
    if(dir!==':memory:'&&process.platform!=='win32')chmodSync(join(dir,'team.db'),0o600);
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;'+
      'CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY,v TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, updated TEXT, body TEXT NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY, at TEXT);'+
      'CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY, body TEXT NOT NULL, attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0);');
  }
  tx(f){
    if(this.db.isTransaction)return f();
    this.db.exec('BEGIN IMMEDIATE');
    try{const a=f();this.db.exec('COMMIT');return a}
    catch(e){this.db.exec('ROLLBACK');throw e}
  }
  get(k,d=null){const a=this.db.prepare('SELECT v FROM kv WHERE k=?').get(k);return a?JSON.parse(a.v):d}
  set(k,v){this.db.prepare('INSERT OR REPLACE INTO kv VALUES (?,?)').run(k,JSON.stringify(v))}
  task(id){const r=this.db.prepare('SELECT body FROM tasks WHERE id=?').get(id);return r?JSON.parse(r.body):null}
  save(t){this.db.prepare('INSERT OR REPLACE INTO tasks VALUES (?,?,?)').run(t.id,t.updatedAt,JSON.stringify(t))}
  all(){return this.db.prepare('SELECT body FROM tasks ORDER BY updated DESC,rowid DESC').all().map(r=>JSON.parse(r.body))}
  next(project,demo){
    const r=this.db.prepare("SELECT body FROM tasks WHERE json_extract(body,'$.job')=1 AND json_extract(body,'$.status')='queued' AND json_extract(body,'$.project')=? AND json_extract(body,'$.demo')=? ORDER BY updated,rowid LIMIT 1").get(project,Number(demo));
    return r&&JSON.parse(r.body);
  }
  firstSeen(id){return this.db.prepare('INSERT OR IGNORE INTO inbox VALUES (?,?)').run(id,new Date().toISOString()).changes===1}
  enqueue(e){this.db.prepare('INSERT INTO outbox(id,body) VALUES (?,?)').run(e.id,JSON.stringify(e))}
  retract(taskId){
    this.db.prepare("DELETE FROM outbox WHERE json_extract(body,'$.taskId')=? AND json_extract(body,'$.type')='assign'").run(taskId);
  }
  head(){const r=this.db.prepare('SELECT * FROM outbox ORDER BY rowid LIMIT 1').get();return r&&{...r,body:JSON.parse(r.body)}}
  sent(id){this.db.prepare('DELETE FROM outbox WHERE id=?').run(id)}
  defer(id,delay){this.db.prepare('UPDATE outbox SET attempts=attempts+1,due=? WHERE id=?').run(Date.now()+delay,id)}
  pending(){return this.db.prepare('SELECT count(*) AS n FROM outbox').get().n}
  close(){this.db.close()}
}
