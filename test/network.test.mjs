import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';
import {join} from 'node:path';
import {mkdirSync,writeFileSync,linkSync} from 'node:fs';
import {png} from './asset-sample.mjs';
import {evidenceRoot,proofSlot,folderProof} from '../lib/proof.mjs';
import {fixture,networkTrial} from './network-fixture.mjs';
import {Wire,parseLink} from '../lib/transport.mjs';
const spec={title:'签到说明',criteria:'说明切日和重复提交',worker:'bravo',reviewer:'charlie',kind:'document'};
const packet=(method,params={})=>({id:randomUUID(),jsonrpc:'2.0',method,params});
const send=(parts,extra={})=>({message:{messageId:randomUUID(),role:'ROLE_USER',parts,...extra},configuration:{returnImmediately:true}});
const act=(d,x)=>d.tool('team_a2a_submit',x);
const options={timeout:120000};
test('A12 · local proof slots reject ambiguous files, non-task paths and linked files',options,async()=>{
  const f=await fixture();
  try{
    const root=join(f.path,'proofs');mkdirSync(root);
    assert.throws(()=>proofSlot({id:'../else',version:1}),/无效/);
    assert.throws(()=>proofSlot({id:'T-ABC123ABC123',version:-1}),/无效/);
    const task={id:'T-ABC123ABC123',version:4,status:'queued',local:true,kind:'build',stage:'build'};
    const slot=join(root,proofSlot(task));mkdirSync(join(slot,'build'),{recursive:true});
    const digestInput=join(slot,'build','index.html');
    const log=join(slot,'run.log'),outside=join(f.path,'outside.txt');
    const request={confirmed:true,exitCode:0,environment:'local',steps:'test'};
    const store={set(){throw Error('must not save unapproved proof')}};
    writeFileSync(outside,'original');linkSync(outside,digestInput);writeFileSync(log,'test');
    await assert.rejects(folderProof(store,root,request,task),/链接/);
    writeFileSync(join(slot,'run.json'),'{}');
    await assert.rejects(folderProof(store,root,request,task),/一份/);
    mkdirSync(join(root,'.git'));assert.throws(()=>evidenceRoot(root),/仓库根/);
  }finally{await f.close();}
});
test('A12 · desktop opt-in, MCP-only handoff, withdrawal, independent review and no path or log disclosure',options,async()=>{
  const f=await fixture();
  try{
    const {a,b,c}=await f.startTeam();
    const {id}=await a.tool('team_a2a_dispatch',{...spec,kind:'build'});
    const localRun={confirmed:true,environment:'Web Mobile QA',steps:'启动并核对首页',exitCode:0};
    const root=join(f.path,'local-only-do-not-send');mkdirSync(root);
    const settings=(device,folder,extra={})=>device.act('settings',{policy:{
      confirmed:true,repo:'',enabled:false,autoAccept:false,paused:false,allowWrite:false,autoPush:false,
      minRemaining:10,trusted:[],proofFolder:folder,confirmProofFolder:true,...extra}});
    const job=await b.task(id);
    const done={id,version:job.version,verdict:'done',summary:'测试构建',body:'本机测试',evidence:'说明',localRun};
    assert.equal((await b.tool('team_a2a_get',{id})).localEvidence.enabled,false);
    await assert.rejects(act(b,done),/证据目录/);
    await assert.rejects(settings(b,root,{confirmProofFolder:false}),/确认/);
    await settings(b,root);
    const status=await b.tool('team_status');
    assert.equal(status.a2a.policy.buildEvidence,true);assert.equal(status.a2a.policy.enabled,false);
    assert(!JSON.stringify(status).includes('local-only-do-not-send'));
    const prepare=async(d,t)=>{
      const {slot,enabled}= (await d.tool('team_a2a_get',{id})).localEvidence;
      assert(enabled);assert.equal(slot,id+'/v'+t.version);
      const dir=join(root,slot);mkdirSync(join(dir,'build'),{recursive:true});
      writeFileSync(join(dir,'build','index.html'),'sample');
      writeFileSync(join(dir,'run.log'),'private-log-never-share');
      return dir;
    };
    await prepare(b,job);
    await assert.rejects(act(b,{...done,localRun:{...localRun,confirmed:false}}),/同意/);
    await assert.rejects(act(b,{...done,localRun:{...localRun,build:root}}),/参数/);
    await assert.rejects(act(b,{...done,version:job.version+1}),/版本/);
    await settings(b,'');await assert.rejects(act(b,done),/证据目录/);
    await settings(b,root);await act(b,done);
    const check=await c.task(id);assert.equal(check.stage,'review');
    const pass={id,version:check.version,ref:check.ref,verdict:'pass',summary:'测试通过',expected:'首屏可用',
      observed:'合成结果',checked:true,evidence:'测试脚本',localRun};
    await settings(c,root);
    const dir=await prepare(c,check);
    await assert.rejects(act(c,pass),/独立/);
    writeFileSync(join(dir,'run.log'),'private-log-never-share-review');
    await assert.rejects(act(c,pass),/截图|录屏/);
    writeFileSync(join(dir,'screen.png'),'this is a text file');
    await assert.rejects(act(c,pass),/文件格式/);
    writeFileSync(join(dir,'screen.png'),png(2));
    await act(c,pass);
    const result=await a.tool('team_a2a_get',{id});
    assert.equal(result.task.status,'passed');assert.equal(result.localEvidence,undefined);
    assert(!/private-log-never-share|local-only-do-not-send|proofFolder|localRun/.test(JSON.stringify(result)));
    const runs=result.task.events.filter(e=>e.run).map(e=>e.run);
    assert.equal(runs.length,2);assert.equal(runs[0].digest,runs[1].digest);
    assert.notEqual(runs[0].logHash,runs[1].logHash);assert.equal(runs[1].screenHash.length,64);
  }finally{await f.close();}
});
test('A01 A03 · four isolated processes, MCP question, owner exits, A2A deduplication, two rounds and owner recovery',options,async()=>{
  const r=await networkTrial();
  assert(r.ownerOffline&&r.ownerRestarted&&r.repeatedMessageDeduplicated);
  assert.equal(r.models,0);assert.equal(r.round,2);assert.equal(r.status,'passed');
});
test('A2A 1.0 · independent stdio agent, pinned discovery, authorization, idempotency, task visibility, cursor, cancel and revocation',options,async()=>{
  const f=await fixture();
  try{
    const {a,b,c,link,host}=await f.startTeam();
    const target=parseLink(link);
    const wrong=new Wire({...target,pin:target.pin.replace(/^./,d=>d==='a'?'b':'a')},'');
    await assert.rejects(wrong.open(),/证书/);wrong.close();
    const open=new Wire(target,'');
    const card=await open.call('/.well-known/agent-card.json',null,{auth:false});
    assert.equal(card.supportedInterfaces[0].protocolVersion,'1.0');
    assert.equal(card.supportedInterfaces[0].protocolBinding,'JSONRPC');
    await assert.rejects(open.call('/a2a',packet('ListTasks'),{auth:false}),e=>e.code==='DENIED');open.close();
    async function cli(mode,inputs=[]){
      const child=spawn(process.execPath,[fileURLToPath(new URL('../tools/a2a-client.mjs',import.meta.url)),mode,'example'],
        {env:{...a.env,CODEX_TEAM_HOME:join(f.path,'external')},windowsHide:true,stdio:['pipe','pipe','ignore']});
      const done=once(child,'exit');
      let raw='';child.stdout.on('data',d=>raw+=d.toString());
      child.stdin.end(inputs.map(x=>JSON.stringify(x)+'\n').join(''));
      assert.equal((await done)[0],0);
      assert(!/verifier|protected|\"token\"/.test(raw),'Agent must not expose local credentials');
      return raw.trim().split('\n').map(s=>JSON.parse(s));
    }
    await host.act('invite',{self:'alpha',confirmed:true});
    const [enroll]=await cli('pair',[{link,self:'alpha',label:'独立客户端'}]);
    const list=packet('ListTasks');
    assert((await cli('rpc',[list]))[0].error);
    const {device,code}=enroll;
    await host.act('authorize',{device,code,confirmed:true});
    assert.equal((await cli('card'))[0].name,card.name);
    const params=send([{data:spec}]);
    const [one,repeat,invalid,third]=await cli('rpc',[
      packet('SendMessage',params),packet('SendMessage',params),
      packet('SendMessage',{...params,metadata:{codexTeam:{priority:2}}}),
      packet('SendMessage',send([{data:{...spec,title:'另一任务'}}]))]);
    const id=one.result.task.id;
    assert.equal(repeat.result.task.id,id);assert(invalid.error);assert.notEqual(third.result.task.id,id);
    assert.equal(one.result.task.status.state,'TASK_STATE_SUBMITTED');
    const first=(await a.a2a('ListTasks',{pageSize:1})).result;
    const second=(await a.a2a('ListTasks',{pageSize:1,pageToken:first.nextPageToken})).result;
    assert.equal(second.nextPageToken,'');assert.notEqual(second.tasks[0].id,first.tasks[0].id);
    assert.equal((await b.a2a('CancelTask',{id})).error.code,-32002);
    const question=(await a.a2a('SendMessage',send([{text:'不完整指令'}]))).result;
    assert(question.message?.parts?.length);assert(!question.task);
    const note=(await c.a2a('SendMessage',send([{text:'验收留言'}],{taskId:id}))).result.task;
    assert.equal(note.history.at(-1).parts[0].text,'验收留言');
    const read=await a.a2a('GetTask',{id,historyLength:0});assert(!read.result.history);
    const privateId=(await b.tool('team_a2a_dispatch',{...spec,worker:'bravo',reviewer:'charlie'})).id;
    assert.equal((await a.a2a('GetTask',{id:privateId})).error.code,-32001);
    assert.equal((await a.a2a('ListTasks',{pageSize:99})).result.tasks.length,2);
    const cancelled=await a.a2a('CancelTask',{id});
    assert.equal(cancelled.result.status.state,'TASK_STATE_CANCELED');
    await host.act('revoke',{device,code,confirmed:true});
    assert((await cli('rpc',[list]))[0].error);
    assert.equal((await a.a2a('GetTask',{id})).result.status.state,'TASK_STATE_CANCELED');
  }finally{await f.close();}
});
test('A04 A06 A08 · atomic plans, input invalidation, stale decisions, offline queue and recovered host',options,async()=>{
  const f=await fixture();
  try{
    const {host,a,b,c}=await f.startTeam();
    const readOnly=await b.tool('team_a2a_dispatch',{...spec,kind:'code',title:'同一身份其他设备也需要本机逐次批准'});
    assert.equal((await b.task(readOnly.id)).approval,true);
    await b.tool('team_a2a_control',{id:readOnly.id,op:'cancel',confirmed:true,version:readOnly.version});
    const plan=items=>a.tool('team_a2a_plan',{goal:'功能开发',items:items.map(x=>({...spec,...x}))});
    await assert.rejects(plan([{key:'independent'},{key:'a',after:['b']},{key:'b',after:['a']}]),/循环/);
    assert.equal((await b.refresh()).tasks.filter(t=>t.status!=='cancelled').length,0);
    const batch=await plan([{key:'build',after:['art','code']},{key:'art'},{key:'code'}]);
    const tasks=Object.fromEntries(batch.tasks.map(t=>[t.key,t.id]));
    assert.equal((await b.task(tasks.build)).waitingFor.length,2);
    const first=await b.task(tasks.art);
    await act(b,{id:first.id,version:first.version,verdict:'blocked',summary:'等待负责人定稿'});
    assert((await b.task(tasks.code)).canSubmit);
    const id=tasks.code;
    const job=await b.task(id);
    const done={id,version:job.version,verdict:'done',summary:'说明文档',body:'按 UTC 统计，按请求去重。',evidence:'对照两条验收项。'};
    await act(b,done);
    const review=await c.task(id);
    const verdict={id,version:review.version,verdict:'pass',summary:'验收完成',checked:true,ref:review.ref,expected:'规则齐全',observed:'两条规则均已写明',evidence:'逐条阅读并核对正文。'};
    await assert.rejects(act(b,verdict));
    await assert.rejects(act(c,{...verdict,ref:'a'.repeat(64)}),/版本/);
    await assert.rejects(act(c,{...verdict,evidence:''}));
    await act(c,verdict);
    assert.equal((await a.task(tasks.build)).waitingFor.length,1);
    const passed=await a.task(id);
    await a.tool('team_a2a_revise',{id,version:passed.version,criteria:'还要说明重启恢复。'});
    assert.equal((await b.task(tasks.build)).waitingFor.length,2);
    await assert.rejects(act(c,verdict));
    await host.act('stopHost',{confirmed:true});
    assert(!(await a.refresh()).connected);
    const draft=await a.tool('team_a2a_dispatch',{...spec,title:'离线暂存，撤回前不得执行'});
    assert.equal(draft.status,'pending');
    await assert.rejects(a.tool('team_a2a_control',{op:'cancel',id:draft.id,version:0}),/确认/);
    const withdrawn=await a.tool('team_a2a_control',{op:'cancel',id:draft.id,version:0,confirmed:true});
    assert.equal(withdrawn.status,'cancelled');
    const pending=await a.tool('team_a2a_dispatch',{...spec,title:'只补发一次'});
    await a.stop();
    await host.act('startHost',{confirmed:true});
    const recovered=await f.boot('alpha');
    const items=(await recovered.refresh()).tasks;
    assert.equal(items.filter(x=>x.id===pending.id).length,1);
    const actual=(await b.refresh()).tasks;
    assert.equal(actual.filter(x=>x.id===pending.id).length,1);
    assert.equal(actual.filter(x=>x.id===draft.id).length,0);
    await host.stop();
    const restarted=await f.boot('hub');
    assert((await restarted.call()).team.host.live);
    assert.equal((await b.task(pending.id)).id,pending.id);
    const access=(await c.call()).team.device;
    await restarted.act('revoke',{device:access.device,code:access.code,confirmed:true});
    const stale=await c.refresh();assert(!stale.connected);assert.equal(stale.policy.enabled,false);
    await assert.rejects(c.act('rpc',{packet:packet('ListTasks')}));
  }finally{await f.close();}
});
test('A12 · missing environment blocks, no RPC bypass, version-bound proofs, independent logs and mandatory screen',options,async()=>{
  const f=await fixture();
  try{
    const {a,b,c}=await f.startTeam(),root=join(f.path,'build');
    const log=join(f.path,'test.json'),other=join(f.path,'check.json');
    mkdirSync(root);writeFileSync(join(root,'index.html'),'test');writeFileSync(log,'{"start":1}');writeFileSync(other,'{"start":2}');
    const {id}=await a.tool('team_a2a_dispatch',{...spec,kind:'build'});
    const proof={id,confirmed:true,environment:'isolated test',log,steps:'local test',exitCode:0,build:root};
    const job=await b.task(id);
    const done={id,version:job.version,verdict:'done',summary:'测试构建',body:'Web Mobile',evidence:'本机检查'};
    await assert.rejects(act(b,done),/本机运行证据/);
    assert((await b.a2a('SendMessage',send([{data:{operation:'handoff',version:job.version,result:done}}],{taskId:id}))).error);
    const p=await b.act('proof',{...proof,version:job.version});
    await act(b,{...done,proofId:p.id});
    const review=await c.task(id);
    await assert.rejects(c.act('proof',{...proof,version:review.version,build:join(f.path,'missing')}),/缺失/);
    await act(c,{id,version:review.version,verdict:'blocked',summary:'等待本机运行环境'});
    const held=await c.task(id);assert.equal(held.status,'blocked');assert(held.canRetry);
    await c.tool('team_a2a_control',{op:'retry',id,version:held.version,confirmed:true});
    const next=await c.task(id);
    await assert.rejects(c.act('proof',{...proof,version:next.version}),/独立/);
    const req={...proof,version:next.version,log:other};
    const q=await c.act('proof',req);
    const pass={id,version:next.version,verdict:'pass',ref:next.ref,summary:'通过',expected:'首屏可用',observed:'合成结果',checked:true,evidence:'测试脚本',proofId:q.id};
    await assert.rejects(act(c,pass),/截图|录屏/);
    writeFileSync(join(root,'index.html'),'different');
    await assert.rejects(c.act('proof',req),/不一致/);
    assert.notEqual((await a.task(id)).status,'passed');
  }finally{await f.close();}
});
