import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {root} from './lib/local.mjs';
import {resolveCli} from './lib/codex.mjs';

const cli=resolveCli(), file=resolve(root,'mcp.mjs');
const call=(args)=>execFileSync(cli,args,{windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:18000});
const installed=()=>JSON.parse(call(['mcp','list','--json'])).find(e=>e.name==='codex_team');
const ours=e=>e&&e.transport?.command===process.execPath&&e.transport.args?.[0]===file;
try{
  const cur=installed();
  if(cur&&!ours(cur))throw Error('已存在其他目录注册的 codex_team。请用原目录的解绑脚本处理后再试，未覆盖原设置。');
  if(process.argv.includes('--remove')){
    if(cur)call(['mcp','remove','codex_team']);
    console.log('已解除本目录与 Codex 的绑定。不会删除任务记录、工作树或项目。');
  }else{
    if(!cur)call(['mcp','add','codex_team','--',process.execPath,file]);
    if(!ours(installed()))throw Error('请用 codex mcp list 检查注册结果。');
    console.log('Codex Team 已连接。请在 Codex 新开对话，输入“用 team_status 查看连接，再用 team_a2a_selfcheck 检查本机三端接力”。');
  }
}catch(e){
  console.error(e.status!==undefined?'Codex 配置访问失败，请检查 CLI 和工作区权限。':e.message);
  process.exitCode=1;
}
