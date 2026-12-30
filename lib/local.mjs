import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import pkg from '../package.json' with {type:'json'};
export const root=fileURLToPath(new URL('../',import.meta.url));
export const dir=process.env.CODEX_TEAM_HOME?resolve(process.env.CODEX_TEAM_HOME):join(process.env.LOCALAPPDATA||join(homedir(),'.local','share'),'CodexTeam-M1');
export const port=Number(process.env.CODEX_TEAM_PORT||47832);
export const base='http://127.0.0.1:'+port;
export const session=join(dir,'session.json');
export const token=()=>JSON.parse(readFileSync(session,'utf8')).token;
export async function request(body,timeout=60000){
  const res=await fetch(base+(body?'/api/action':'/api/state'),{method:body?'POST':'GET',redirect:'error',
    headers:{authorization:'Bearer '+token(),'content-type':'application/json'},signal:AbortSignal.timeout(timeout),
    body:body?JSON.stringify(body):undefined});
  const data=await res.json();
  if(!res.ok)throw Error(data.error||'本机服务未能处理请求');
  return data;
}
export async function ensureServer(){
  const existing=await request(null,1600).catch(()=>null);
  if(existing?.version===pkg.version)return;
  if(existing?.version)throw Error('正在运行其他版本。请先核对待办，关闭原窗口并停止旧服务。');
  const child=spawn(process.execPath,[join(root,'server.mjs')],{cwd:root,windowsHide:true,detached:true,stdio:'ignore'});
  child.on('error',()=>{});child.unref();
  for(let i=0;i<60;i++){
    await delay(180);
    try{if((await request(null,1200)).version===pkg.version)return}catch{}
  }
  throw Error('未能连接本机 Codex Team，请检查版本、目录权限和本机端口 '+port+'。');
}
export async function openWindow(){
  if(process.platform!=='win32')throw Error('控制台启动入口需要 Windows');
  const child=spawn(join(root,'CodexTeam.exe'),[],{cwd:root,detached:true,stdio:'ignore'});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});
  child.unref();
}
