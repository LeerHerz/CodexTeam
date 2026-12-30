// A deliberately separate process, exclusively for generated test repositories.
// It has no model account. Only the local, bundled test callback is used.
import {spawnSync} from 'node:child_process';
import {writeFileSync,realpathSync} from 'node:fs';
import {join,basename,dirname} from 'node:path';
import assert from 'node:assert/strict';
import {Store} from '../lib/store.mjs';
import {DesktopTeam,defaultPolicy} from '../lib/team.mjs';
import {makeRunner,recoverDelivery,workflow} from '../lib/git.mjs';
const sandbox=realpathSync(process.env.CT_TEST_ROOT);
assert.match(basename(sandbox),/^ct-a2a-[\w-]{6}$/);
assert(process.send&&process.env.GIT_ALLOW_PROTOCOL==='file');
const role=process.env.CT_TEST_ROLE;
assert(['bravo','bravo2','charlie'].includes(role));
const repo=realpathSync(join(sandbox,role+'-repo')),home=join(sandbox,role+'-bot');
assert.equal(dirname(repo),sandbox);
const store=new Store(home);
const self=role==='charlie'?role:'bravo';
const v1='export function reward(){return 1;}';
const v2='export function reward(data,user,date){const k=user+":"+date;if(data[k])return 0;data[k]=true;return 1;}';
let quota=78,calls=0,probes=0,observations=[],runnerError='';
const config=()=>({...team.agent.policy,self,repo,project:team.agent.project});
async function model({cwd,write,prompt}){
  calls++;
  assert(prompt.includes('CT_WORKFLOW_TEST'));
  assert.notEqual(realpathSync(cwd),repo);
  assert(realpathSync(cwd).startsWith(home));
  if(self==='bravo'){
    assert(write);
    const round=JSON.parse(prompt.split('\n').find(x=>x.startsWith('{"id":"T-'))).round;
    writeFileSync(join(cwd,'reward.mjs'),round===1?v1:v2);
    return {verdict:'done',summary:'提交签到实现',evidence:'已交付函数，需独立验证重复提交。'};
  }
  assert(!write);
  const r=spawnSync(process.execPath,['check.mjs'],{cwd,encoding:'utf8',windowsHide:true,
    env:{SystemRoot:process.env.SystemRoot,TEMP:sandbox,TMP:sandbox},timeout:5000});
  observations.push({actual:JSON.parse(r.stdout),exit:r.status});
  return {verdict:r.status===0?'pass':'fail',summary:r.status===0?'发奖次数符合预期':'同日重复发奖',
    evidence:'期望 [1,0,0,1,1]，实测 '+r.stdout.trim(),checks:[{name:'node',exitCode:r.status}]};
}
const team=new DesktopTeam(store,{probe:async()=>{probes++;return {auth:'chatgpt',available:quota!==null,remaining:quota};},
  runner:async(t,signal,p)=>{
    try{
      assert.equal(workflow(repo).digest,t.workflow);
      return await makeRunner(team.agent.db,config(),model)(t,signal,p);
    }catch(e){runnerError=e.message;throw e;}
  },recover:(t,s)=>recoverDelivery(team.agent.db,config())(t,s)});
await team.init;
async function handle(x){
  if(x.op==='join')return team.act({op:'join',link:x.link,confirmed:true,self,label:'fixture-'+role});
  if(x.op==='settings'){
    await team.act({op:'refresh'});
    return team.act({op:'settings',policy:{...defaultPolicy(),confirmed:true,repo,enabled:true,allowWrite:self==='bravo',
      autoPush:self==='bravo',autoAccept:x.auto,trusted:x.auto?['alpha']:[]}});
  }
  if(x.op==='approve'){
    await team.act({op:'refresh'});
    const t=team.state().tasks.find(t=>t.id===x.id);
    return team.act({op:'approve',id:t.id,version:t.version,confirmed:true});
  }
  if(x.op==='stop'){await team.close();store.close();return {closed:true};}
  if(x.op==='tick'){
    if(x.quota!==undefined){quota=x.quota;team.agent.next=0;}
    const orig=team.agent.db.set.bind(team.agent.db);
    if(x.interrupt)team.agent.db.set=(key,value)=>{
      if(key==='attempt'&&value?.command)throw Error('interrupted');
      return orig(key,value);
    };
    try{await team.agent.tick();}
    catch(e){if(e.message!=='interrupted')throw e;return {interrupted:true,calls,probes,runnerError};}
    finally{team.agent.db.set=orig;}
  }
  await team.act({op:'refresh'});
  return {calls,probes,observations,tasks:team.state().tasks.map(({id,round,stage,status,gate,approval,reason})=>({id,round,stage,status,gate,approval,reason}))};
}
process.on('message',async data=>{
  try{const response=await handle(data);process.send({response},()=>{if(data.op==='stop')process.disconnect();});}
  catch(e){process.send({error:String(e.message).slice(0,200)});}
});
