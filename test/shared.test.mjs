import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempDisposableSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { Store } from '../lib/store.mjs';
import { LocalBoard,labProject } from '../lib/board.mjs';
import { SharedClient } from '../lib/shared-client.mjs';
import { sample, simulate, RelayLab } from '../lib/relay-lab.mjs';
import { taskId } from '../lib/engine.mjs';
import { record } from './evidence.mjs';

const direct={...sample,scenario:'direct'};
const probe=async()=>({auth:'chatgpt',available:true,remaining:80});
const packet=(t,action,extra={})=>({id:t.id,project:labProject,version:t.version,eventId:randomUUID(),action,...extra});
const create=(session,overrides={})=>session.send(packet({id:taskId(),version:0},'create',{spec:{...direct,...overrides}})).id;
const at=(board,id)=>board.list().find(t=>t.id===id);
const fixture=(test,options={})=>{
  const stores=[];
  const open=()=>{const s=new Store(':memory:');stores.push(s);return s;};
  test.after(()=>{
    try {if(process.env.CODEX_TEAM_TEST_EVIDENCE==='1')record(test,board.list(),{calls});}
    finally {for(const s of stores) s.close();}
  });
  const board=new LocalBoard(open(),options);
  const clients={};
  let calls=[];
  const runner=async (t,signal)=>{calls.push([t.id,t.stage,t.round]);return simulate(t,signal);};
  const add=(member,options={})=>new SharedClient(options.local||open(),options.source||board.session(member,options.device||member),
    {policy:{enabled:true,autoAccept:true},runner,probe,...options});
  for (const m of ['alpha','bravo','charlie']) clients[m]=add(m);
  return {...clients,board,add,open,calls};
};

test('A02/A03 · independent processes race, owner exits, reviewer rejects then accepts and owner restarts', {timeout:30000}, async t=>{
  const root=mkdtempDisposableSync(join(tmpdir(),'ct-independent-'));
  const children=new Set();
  t.after(async()=>{
    for (const p of children) {if (p.exitCode==null) {const end=once(p,'exit');p.kill();await end;}}
    root.remove();
  });
  async function launch(self,device=self) {
    const p=fork(new URL('./relay-device.mjs',import.meta.url),[root.path,self,device],{
      env:{SystemRoot:process.env.SystemRoot,TEMP:root.path,TMP:root.path,HOME:root.path},
      windowsHide:true,stdio:['ignore','ignore','inherit','ipc']});
    children.add(p);
    assert.deepEqual((await once(p,'message'))[0],{ready:true});
    return async op=>{
      const response=once(p,op==='stop'?'exit':'message');
      p.send(op);
      const [v]=await response;
      if (op==='stop') {children.delete(p);assert.equal(v,0);return;}
      assert.equal(v.error,undefined);
      return v;
    };
  }
  let a=await launch('alpha');
  const first=(await a('create')).rows[0];
  await a('stop');
  const [b,b2,c]=await Promise.all([launch('bravo'),launch('bravo','bravo2'),launch('charlie')]);
  const race=await Promise.all([b('tick'),b2('tick')]);
  assert.equal(race.filter(x=>x.ran).length,1);
  assert.equal(race[0].calls+race[1].calls,1);
  const rejected=(await c('tick')).rows[0];
  assert.equal(rejected.round,2);
  assert.equal(rejected.events.at(-1).type,'fail');
  const next=await Promise.all([b('tick'),b2('tick')]);
  assert.equal(next[0].calls+next[1].calls,2);
  assert.equal((await c('tick')).calls,2);
  await Promise.all([b('stop'),b2('stop'),c('stop')]);
  a=await launch('alpha');
  const final=(await a('sync')).rows[0];
  await a('stop');
  assert.equal(final.id,first.id);
  assert.equal(final.status,'passed');
  assert.equal(final.attempts.length,4);
  const proof=final.events.filter(e=>['done','fail','pass'].includes(e.type));
  assert.deepEqual(proof.map(e=>e.from),['bravo','charlie','bravo','charlie']);
  assert.deepEqual(proof.map(e=>e.type),['done','fail','done','pass']);
  assert.equal(proof[0].ref,proof[1].ref);
  assert.equal(proof[2].ref,proof[3].ref);
  assert.notEqual(proof[0].ref,proof[2].ref);
  assert.ok(proof.every(e=>e.evidence));
  assert.doesNotMatch(JSON.stringify(final),/"secret"|"grant"|"lease"/);
  record(t,[final],{alphaProcessExited:true,firstBuildCalls:race[0].calls+race[1].calls,totalBuildCalls:next[0].calls+next[1].calls});
});

test('A02 · actor + event deduplication, stolen, wrong-device, wrong-project and stale leases rejected', t=>{
  let time=100;
  const {board,alpha,bravo,charlie,open}=fixture(t,{clock:()=>time,leaseMs:1000});
  const cmd=packet({id:taskId(),version:0},'create',{spec:direct});
  const ack=alpha.source.send(cmd);
  assert.deepEqual(alpha.source.send(cmd),ack);
  assert.throws(()=>alpha.source.send({...cmd,spec:sample}),/事件/);
  const job=at(board,ack.id);
  assert.equal(board.session('bravo','b2').claim({...job,project:'elsewhere'}),null);
  assert.equal(new LocalBoard(board.store,{project:'other.project'}).list().length,0);
  assert.throws(()=>new LocalBoard(open(),{project:'game'}),/命名空间/);
  assert.equal(charlie.source.claim(job),null);
  const grant=bravo.source.claim(job);
  assert.ok(grant);
  assert.equal(bravo.source.claim(job),null);
  const result=packet(grant,'result',{grant,result:{verdict:'done',summary:'ok',evidence:'ok',ref:'3'.repeat(40),base:'a'.repeat(40)}});
  assert.throws(()=>board.session('bravo','b2').send(result),/执行权/);
  assert.throws(()=>charlie.source.send(result),/执行权/);
  assert.throws(()=>bravo.source.send({...result,grant:{...grant,secret:'fake'}}),/执行权/);
  time+=600;
  assert.equal(bravo.source.renew(grant),true);
  time+=600;
  const delivered=bravo.source.send(result);
  assert.equal(delivered.type,'done');
  assert.deepEqual(bravo.source.send(result),delivered);
  assert.equal(at(board,job.id).events.filter(e=>e.type==='done').length,1);
  assert.throws(()=>bravo.source.send({...result,eventId:randomUUID()}),/已变更/);
  const review=charlie.source.claim(at(board,job.id));
  time+=1001;
  assert.equal(charlie.source.renew(review),false);
  assert.throws(()=>charlie.source.send(packet(review,'result',{grant:review})),/已变更/);
  const expired=at(board,job.id);
  assert.equal(expired.status,'blocked');
  assert.equal(expired.attempts.at(-1).outcome,'expired');
  assert.equal(charlie.source.claim(expired),null);
  assert.throws(()=>charlie.command('retry',{id:job.id}),/核对/);
  charlie.command('retry',{id:job.id,confirmed:true});
  assert.ok(charlie.source.claim(at(board,job.id)));
});

test('A04 · several prerequisites, priorities, FIFO ties, missing inputs and cycle chain',async t=>{
  const {alpha:a,bravo:b,charlie:c,board,calls}=fixture(t);
  const art=a.command('create',{...direct,title:'素材',priority:0}).id;
  const code=a.command('create',{...direct,title:'框架',priority:1}).id;
  const integration=a.command('create',{...direct,title:'集成',dependencies:[art,code],priority:2}).id;
  const later=a.command('create',{...direct,title:'其他',priority:1}).id;
  assert.deepEqual(at(board,integration).waitingFor,[art,code]);
  assert.throws(()=>a.command('revise',{id:art,dependencies:[integration]}),new RegExp(art+' → '+integration+' → '+art));
  assert.throws(()=>a.command('create',{...direct,dependencies:[taskId()]}),/前置/);
  a.command('pause',{id:art});
  await b.tick();await c.tick();
  assert.equal(calls[0][0],code);
  assert.deepEqual(at(board,integration).waitingFor,[art]);
  await b.tick();await c.tick();
  assert.equal(calls[2][0],later);
  assert.equal(await b.tick(),false);
  a.command('resume',{id:art});
  await b.tick();await c.tick();
  assert.deepEqual(at(board,integration).waitingFor,[]);
  await b.tick();await c.tick();
  assert.equal(at(board,integration).status,'passed');
  assert.deepEqual(at(board,integration).inputs.map(i=>i.ref),[at(board,art).ref,at(board,code).ref]);
  a.command('revise',{id:art,criteria:'增加尺寸限制'});
  const invalid=at(board,integration);
  assert.equal(invalid.revision,2);
  assert.deepEqual(invalid.waitingFor,[art]);
  assert.equal(invalid.ref,'');
  assert.ok(invalid.events.some(e=>e.type==='pass'&&e.revision===1));
  assert.equal(at(board,code).status,'passed');
});

test('A05 · four failures turn into one owner decision, no silent fifth execution',async t=>{
  const {alpha:a,bravo:b,charlie:c,board,calls}=fixture(t);
  const {id}=a.command('create',{...sample,scenario:'reject'});
  for(let i=0;i<5;i++){await b.tick();await c.tick();}
  const end=at(board,id);
  assert.equal(end.status,'question');
  assert.equal(end.round,4);
  assert.equal(end.limit,true);
  assert.equal(new Set(end.events.filter(e=>e.type==='fail').map(e=>e.ref)).size,4);
  assert.equal(calls.length,8);
  a.sync();
  assert.deepEqual(a.inbox().decisions,[id]);
  assert.throws(()=>a.command('reply',{id,text:'继续'}),/待答复/);
  a.command('revise',{id,criteria:'调整范围'});
  assert.equal(at(board,id).round,1);
  assert.equal(at(board,id).revisions.length,2);
});

test('A06 · self-review, empty or wrong evidence, failed execution and old revision cannot pass',async t=>{
  const {alpha:a,bravo:b,charlie:c,board}=fixture(t);
  assert.throws(()=>a.command('create',{...direct,reviewer:'bravo'}),/不同/);
  const {id}=a.command('create',direct);
  await b.tick();
  for (const bad of [{evidence:' '},{ref:'f'.repeat(40)},{checks:[]},{checked:false},{checks:[{name:'node',exitCode:1}]}]) {
    const t=at(board,id);
    const grant=c.source.claim(t);
    const result={...await simulate(t,new AbortController().signal),...bad};
    const ack=c.source.send(packet(grant,'result',{grant,result}));
    assert.equal(ack.type,'invalid');
    assert.equal(ack.status,'blocked');
    c.command('retry',{id,confirmed:true});
  }
  const old=at(board,id);
  const grant=c.source.claim(old);
  a.command('revise',{id,criteria:'新标准'});
  const res=await simulate(old,new AbortController().signal);
  assert.throws(()=>c.source.send(packet(grant,'result',{grant,result:res})),/已变更/);
  assert.equal(at(board,id).revision,2);
  assert.equal(at(board,id).status,'queued');
  assert.equal(at(board,id).events.some(e=>e.type==='pass'),false);
});

test('A01/A07 · local approval is durable, scoped to version, peer cannot reply or escalate',async t=>{
  const {alpha:a,add,charlie:c,board,open}=fixture(t);
  const local=open(), b=add('bravo',{local,policy:{enabled:true}});
  const {id}=a.command('create',{...direct,scenario:'clarify'});
  assert.equal(await b.tick(),false);
  assert.deepEqual(b.inbox().approvals,[id]);
  const after=add('bravo',{local});
  assert.deepEqual(after.inbox().approvals,[id]);
  assert.throws(()=>c.command('approve',{id}),/本机/);
  after.command('approve',{id});
  await add('bravo',{local}).tick();
  assert.equal(at(board,id).status,'question');
  assert.throws(()=>c.command('reply',{id,text:'UTC'}),/发起人/);
  a.command('reply',{id,text:'按 UTC 零点'});
  assert.match(at(board,id).context,/UTC/);
  assert.equal(await after.tick(),false);
  assert.deepEqual(after.inbox().approvals,[id]);
  after.command('approve',{id});
  a.command('revise',{id,criteria:'新标准'});
  assert.equal(await after.tick(),false);
  assert.deepEqual(after.inbox().approvals,[id]);
  after.configure({enabled:false});
  assert.throws(()=>after.command('approve',{id}),/本机/);
  assert.throws(()=>after.configure({allowWrite:false,autoPush:true}),/权限/);
  assert.throws(()=>a.command('create',{...direct,title:'secret=some-private-value'}),/敏感/);
});

for (const lost of ['before','after']) test('A07 · lost acknowledgement '+lost+' transaction, restart reconciles before retry',async t=>{
  const {alpha:a,add,board,open,calls}=fixture(t);
  const {id}=a.command('create',direct);
  const local=open(), source=board.session('bravo','bravo');
  let sent=0;
  const bad={...source,send(cmd){
    sent++;
    if (lost==='after') source.send(cmd);
    throw Error('offline');
  }};
  const b=add('bravo',{local,source:bad});
  await b.tick();
  assert.ok(b.journal.command);
  assert.equal(sent,1);
  assert.equal(await b.tick(),false);
  assert.equal(sent,1);
  const again=add('bravo',{local,source});
  again.sync(true);
  assert.equal(await again.tick(),false);
  assert.equal(again.journal,null);
  assert.equal(at(board,id).stage,'review');
  assert.equal(at(board,id).events.filter(e=>e.type==='done').length,1);
  assert.equal(calls.length,1);
});

test('A07 · uncertain worktree stays blocked after abrupt interruption',async t=>{
  const {alpha:a,bravo:b,board,add,calls}=fixture(t);
  const {id}=a.command('create',direct);
  const grant=b.source.claim(at(board,id));
  b.db.set('attempt',{grant});
  await add('bravo',{local:b.db}).tick();
  assert.equal(at(board,id).status,'blocked');
  assert.match(at(board,id).reason,/中断/);
  assert.equal(calls.length,0);
});

test('A08 · offline draft retracts, existing cancellation reaches board before late success',async t=>{
  const {alpha:a,bravo:b,charlie:c,board,calls}=fixture(t);
  a.setOnline(false);
  const draft=a.command('create',direct);
  assert.equal(draft.status,'pending');
  assert.equal(a.command('cancel',{id:draft.id}).localOnly,true);
  a.setOnline(true);
  assert.equal(board.list().length,0);
  assert.equal(await b.tick(),false);
  const {id}=a.command('create',direct);
  await b.tick();
  const review=at(board,id), grant=c.source.claim(review);
  a.sync();
  a.setOnline(false);
  assert.equal(a.command('cancel',{id}).status,'pending');
  assert.equal(a.outbox.length,1);
  a.setOnline(true);
  const result=await simulate(review,new AbortController().signal);
  assert.throws(()=>c.source.send(packet(grant,'result',{grant,result})),/已变更/);
  assert.equal(at(board,id).status,'cancelled');
  assert.equal(at(board,id).ref,review.ref);
  assert.equal(at(board,id).attempts.at(-1).outcome,'cancel');
  assert.equal(calls.length,1);
});

test('A08 · pause denies active result, enforces site check and prevents concurrent tick', async t=>{
  const {alpha:a,add,board}=fixture(t,{leaseMs:240});
  let started;
  const start=new Promise(resolve=>started=resolve);
  const b=add('bravo',{runner:async(job,signal)=>{
    started();
    await once(signal,'abort');
    return {verdict:'done',base:'a'.repeat(40),ref:'1'.repeat(40),evidence:'stale',summary:'too late'};
  }});
  const {id}=a.command('create',direct);
  const pending=b.tick();
  await start;
  assert.equal(await b.tick(),false);
  await delay(320);
  assert.equal(at(board,id).status,'working');
  a.command('pause',{id});
  b.sync();
  await pending;
  assert.equal(at(board,id).status,'paused');
  a.command('resume',{id});
  assert.equal(at(board,id).status,'blocked');
  assert.equal(at(board,id).ref,'');
  assert.equal(await b.tick(),false);
  b.command('retry',{id,confirmed:true});
  assert.equal(at(board,id).status,'queued');
});

test('A09 · login, unreadable quotas, malformed values and reserve line fail before claim',async t=>{
  const {alpha:a,add,board,calls}=fixture(t);
  const {id}=a.command('create',direct);
  for (const quota of [{auth:'other'},{available:false},{remaining:undefined},{remaining:NaN},{remaining:110},{remaining:10},{remaining:9}]) {
    const b=add('bravo',{probe:async()=>({...await probe(),...quota})});
    assert.equal(await b.tick(),false);
    assert.deepEqual(b.inbox().blocked,[id]);
  }
  assert.equal(calls.length,0);
  assert.equal(at(board,id).attempts.length,0);
  const b=add('bravo',{probe:async()=>({...await probe(),remaining:11})});
  assert.equal(await b.tick(),true);
  assert.equal(calls.length,1);
});

test('Relay lab · persists three independent stores and isolates simulated approvals',async t=>{
  const root=mkdtempDisposableSync(join(tmpdir(),'relay-'));
  let lab=new RelayLab(root.path);
  t.after(()=>{lab.close();root.remove();});
  const done=await lab.act({op:'demo'});
  assert.equal(done.status,'passed');
  assert.equal(lab.state().peers.bravo.autoAccept,false);
  const {id}=await lab.act({op:'create',member:'charlie',...direct,worker:'alpha',reviewer:'bravo'});
  await lab.act({op:'device',member:'charlie',online:false});
  lab.close();
  lab=new RelayLab(root.path);
  assert.deepEqual(lab.state().peers.alpha.inbox.approvals,[id]);
  assert.equal(lab.state().peers.charlie.online,false);
  assert.deepEqual(lab.state().tasks.find(t=>t.id===done.id).walkthrough.map(x=>x.type),['offline','build','review','build','review','online']);
  await lab.act({op:'approve',member:'alpha',id});
  await lab.act({op:'step',member:'alpha'});
  assert.equal(lab.state().tasks.find(t=>t.id===id).stage,'review');
  assert.doesNotMatch(JSON.stringify(lab.state()),/"secret"|"grant"|"lease"/);
});

test('A08 · offline stop wins over later pickup, never crosses a newer requirement or decision',async t=>{
  const {alpha:a,bravo:b,board}=fixture(t);
  const {id}=a.command('create',direct);
  a.setOnline(false);
  assert.equal(a.command('cancel',{id}).status,'pending');
  const g=b.source.claim(at(board,id));
  a.setOnline(true);
  assert.equal(at(board,id).status,'cancelled');
  assert.equal(b.source.renew(g),false);
  assert.throws(()=>b.source.send(packet(g,'result',{grant:g,result:{verdict:'done'}})),/已变更/);
  const a2=board.session('alpha','second');
  for(const intervening of ['revise','pause']){
    const next=a.command('create',direct);
    a.setOnline(false);
    a.command('cancel',{id:next.id});
    a2.send(packet(at(board,next.id),intervening,{spec:{title:'已改变'}}));
    a.setOnline(true);
    assert.equal(at(board,next.id).status,intervening==='pause'?'paused':'queued');
    assert.equal(a.db.get('conflicts').at(-1).id,next.id);
  }
});

for (const commit of [true,false]) test('A08 · cancel when create ACK is unknown, published='+commit,async t=>{
  const {board,add,open,bravo:b,calls}=fixture(t);
  const local=open(), source=board.session('alpha','alpha');
  const faulty={...source,send(cmd){
    if(commit) source.send(cmd);
    throw Error('lost');
  }};
  const a=add('alpha',{local,source:faulty});
  const {id}=a.command('create',direct);
  assert.equal(a.outbox[0].tried,true);
  a.setOnline(false);
  a.command('cancel',{id});
  const restored=add('alpha',{local,source});
  restored.sync(true);
  assert.equal(restored.outbox.length,0);
  assert.equal(restored.snapshot().find(t=>t.id===id).status,'cancelled');
  assert.equal(board.list().length,commit?1:0);
  assert.equal(await b.tick(),false);
  assert.equal(calls.length,0);
});

test('A06 · revoke or revise while quota probe is pending, no stale start or approval reuse',async t=>{
  const {alpha:a,add,board,calls}=fixture(t);
  const {id}=a.command('create',direct);
  const b=add('bravo',{probe:async()=>{b.configure({enabled:false});return probe();}});
  assert.equal(await b.tick(),false);
  const b2=add('bravo',{probe:async()=>{a.command('revise',{id,criteria:'版本已变化'});return probe();}});
  assert.equal(await b2.tick(),false);
  assert.equal(at(board,id).attempts.length,0);
  assert.equal(calls.length,0);
});

test('M1 · device capacity, identity binding, project boundary and lease expiry across restarts',async t=>{
  let time=0;
  const {alpha:a,bravo:b,board,add,open}=fixture(t,{clock:()=>time,leaseMs:1000});
  const one=a.command('create',direct), two=a.command('create',direct);
  const g=b.source.claim(at(board,one.id));
  assert.equal(b.source.claim(at(board,two.id)),null);
  assert.throws(()=>add('charlie',{local:b.db}),/绑定/);
  const alien=new LocalBoard(open(),{project:'other.test'}).session('bravo','bravo');
  assert.equal(alien.claim(at(board,two.id)),null);
  b.db.set('attempt',{grant:g});
  time=1010;
  const booted=add('bravo',{local:b.db,recover:()=>assert.fail('stale claim must not recover')});
  assert.equal(await booted.tick(),false);
  assert.equal(at(board,one.id).status,'blocked');
  assert.equal(await booted.tick(),true);
  assert.equal(at(board,two.id).stage,'review');
});

test('A04 · manual and automatic advancement unlock integration only after both inputs pass',async t=>{
  const lab=new RelayLab(':memory:');
  t.after(()=>lab.close());
  const {id,art,code}=await lab.act({op:'dependencies'});
  const lookup=id=>lab.state().tasks.find(t=>t.id===id);
  assert.equal(lookup(art).status,'paused');
  assert.equal(lookup(code).status,'passed');
  assert.deepEqual(lookup(id).waitingFor,[art]);
  assert.equal(lookup(id).approval,false);
  assert.ok(lookup(code).attempts.every(a=>a.authorization==='manual'));
  await lab.act({op:'auto',value:true});
  await lab.pump();
  assert.equal(lookup(id).attempts.length,0);
  await lab.act({op:'resume',id:art,member:'alpha'});
  await lab.pump();
  assert.equal(lookup(art).approval,true);
  for(const member of ['bravo','charlie'])await lab.act({op:'device',member,autoAccept:true});
  await lab.pump();
  assert.equal(lookup(art).status,'passed');
  assert.deepEqual(lookup(id).waitingFor,[]);
  assert.equal(lookup(id).attempts.length,0);
  await lab.pump();
  assert.equal(lookup(id).status,'passed');
  assert.ok(lookup(id).attempts.every(a=>a.authorization==='auto'));
  await lab.act({op:'revise',member:'alpha',id:art,criteria:'尺寸调整'});
  assert.equal(lookup(id).revision,2);
  assert.deepEqual(lookup(id).waitingFor,[art]);
  assert.equal(lookup(code).revision,1);
  record(t,lab.state().tasks,{art,code,integration:id});
});

test('A07 · disconnected client pending controls survive its database and daemon restarting',async t=>{
  const temp=mkdtempDisposableSync(join(tmpdir(),'ct-control-'));
  let lab=new RelayLab(temp.path);
  t.after(()=>{lab.close();temp.remove();});
  const {id}=await lab.act({op:'create',member:'alpha',...direct});
  await lab.act({op:'device',member:'alpha',online:false});
  assert.equal((await lab.act({op:'cancel',member:'alpha',id})).status,'pending');
  lab.close();
  lab=new RelayLab(temp.path);
  assert.equal(lab.state().peers.alpha.pending,1);
  assert.equal(lab.state().peers.alpha.online,false);
  await lab.act({op:'device',member:'alpha',online:true});
  assert.equal(lab.state().tasks[0].status,'cancelled');
  assert.equal(lab.state().peers.alpha.pending,0);
  assert.equal(lab.state().tasks[0].attempts.length,0);
  record(t,lab.state().tasks,{queuedBeforeRestart:1,pendingNow:lab.state().peers.alpha.pending});
});
