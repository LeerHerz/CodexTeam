import test from 'node:test';
import assert from 'node:assert/strict';
import {fork,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import {defaultPolicy} from '../lib/team.mjs';
import {fixture,freshPort} from './network-fixture.mjs';
import {record} from './evidence.mjs';
const check=`import {reward} from './reward.mjs';
let data={};
const observed=[reward(data,'Alpha','day-1'),reward(data,'Alpha','day-1')];
data=JSON.parse(JSON.stringify(data));
observed.push(reward(data,'Alpha','day-1'),reward(data,'Alpha','day-2'),reward(data,'Bravo','day-1'));
console.log(JSON.stringify(observed));
if(JSON.stringify(observed)!=='[1,0,0,1,1]')process.exitCode=1;`;
test('A02 A03 A05 A07 A09 · TLS, simultaneous devices, Git handoff, restart after commit, quotas, independent failure and pass',{timeout:150000},async t=>{
  const f=await fixture(),roles=new Set();
  try{
    const host=await f.boot('hub'),a=await f.boot('alpha');
    const {link}=await host.act('host',{host:'127.0.0.1',port:await freshPort(),team:'code-qa',standalone:true,confirmed:true});
    const bind=async(self,joiner)=>{
      await host.act('invite',{self,confirmed:true});
      const {device,code}=await joiner();
      await host.act('authorize',{device,code,confirmed:true});
    };
    await bind('alpha',()=>a.act('join',{self:'alpha',label:'alpha-fixture',link,confirmed:true}));
    await a.refresh();
    const env={...a.env,CT_TEST_ROOT:f.path,LANG:'C',GIT_AUTHOR_NAME:'Team Fixture',GIT_AUTHOR_EMAIL:'local@example.invalid',
      GIT_COMMITTER_NAME:'Team Fixture',GIT_COMMITTER_EMAIL:'local@example.invalid',GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'};
    const git=(cwd,...args)=>execFileSync('git',['-c','core.fsmonitor=false','-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),'-c','commit.gpgSign=false',...args],{cwd,env,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
    const root=f.path,origin=join(root,'origin.git'),repo=join(root,'alpha-repo');
    git(root,'init','--initial-branch=main','--bare',origin);
    git(root,'init','--initial-branch=main',repo);
    writeFileSync(join(repo,'WORKFLOW.md'),'CT_WORKFLOW_TEST\n');
    writeFileSync(join(repo,'check.mjs'),check);
    git(repo,'add','.');git(repo,'commit','-m','Initial test');
    git(repo,'remote','add','origin',origin);
    git(repo,'push','origin','main');
    const base=git(origin,'rev-parse','main');
    for(const role of ['bravo','bravo2','charlie'])git(root,'clone','--no-local',origin,join(root,role+'-repo'));
    await a.act('settings',{policy:{...defaultPolicy(),repo,confirmed:true}});
    async function peer(role,restart=false){
      const worker=fork(new URL('./network-git-peer.mjs',import.meta.url),[],{env:{...env,CT_TEST_ROLE:role},execArgv:[],silent:true,windowsHide:true});
      const dead=once(worker,'exit');
      const call=async(op,fields={})=>{
        const cancel=new AbortController();
        const response=once(worker,'message',{signal:cancel.signal});
        const timer=setTimeout(()=>cancel.abort(),45000);
        const ended=()=>cancel.abort();
        worker.once('exit',ended);
        try{
          worker.send({...fields,op});
          const [event]=await response;
          if(event.error)throw Error(event.error);
          return event.response;
        }finally{clearTimeout(timer);worker.off('exit',ended);}
      };
      const device={role,pid:worker.pid,call,close:async()=>{
        if(worker.exitCode===null&&worker.signalCode===null){
          if(worker.connected)await call('stop').catch(()=>worker.kill());else worker.kill();
        }
        await dead;roles.delete(device);
      }};
      roles.add(device);
      if(!restart)await bind(role==='charlie'?role:'bravo',()=>call('join',{link}));
      return device;
    }
    let b=await peer('bravo'),b2=await peer('bravo2'),c=await peer('charlie');
    await Promise.all([b.call('settings',{auto:false}),b2.call('settings',{auto:true}),c.call('settings',{auto:true})]);
    const {id}=await a.tool('team_a2a_dispatch',{title:'隔离测试仓库签到',kind:'code',criteria:'每个用户同日只奖励一次，重启保留，次日恢复。',worker:'bravo',reviewer:'charlie'});
    await a.stop();
    const held=await b.call('tick');assert(held.tasks[0].approval);assert.equal(held.probes,0);
    await b.call('approve',{id});
    await b.close();b=await peer('bravo',true);
    const low=await b.call('tick',{quota:10});
    assert.equal(low.calls,0);assert.match(low.tasks[0].gate,/保留线/);
    const unknown=await b.call('tick',{quota:null});
    assert.equal(unknown.calls,0);assert.match(unknown.tasks[0].gate,/额度/);
    const attempts=await Promise.all([b,b2].map(d=>d.call('tick',{quota:71,interrupt:true})));
    const winner=attempts.findIndex(r=>r.interrupted);
    assert.equal(attempts[0].calls+attempts[1].calls,1,JSON.stringify(attempts));
    assert(winner>=0,'Neither device published an initial commit');
    const first=git(origin,'rev-parse','refs/heads/codex-team/'+id+'/v1/r1');
    const old=[b,b2][winner];await old.close();
    const recovered=await peer(old.role,true);
    const ack=await recovered.call('tick');
    assert.equal(ack.calls,0);assert.equal(ack.tasks[0].stage,'review');
    const fail=await c.call('tick');
    assert.deepEqual(fail.observations,[{actual:[1,1,1,1,1],exit:1}]);
    assert.equal(fail.tasks[0].round,2);
    const active=winner===1?recovered:b2;
    const revised=await active.call('tick');
    assert.equal(revised.tasks[0].stage,'review');
    const second=git(origin,'rev-parse','refs/heads/codex-team/'+id+'/v1/r2');
    const pass=await c.call('tick');
    assert.equal(pass.tasks[0].status,'passed');
    assert.deepEqual(pass.observations[1],{actual:[1,0,0,1,1],exit:0});
    const returned=await f.boot('alpha'),task=await returned.task(id);
    assert.equal(task.ref,second);assert.equal(task.attempts.length,4);
    assert.deepEqual(task.events.filter(e=>['fail','pass'].includes(e.type)).map(e=>[e.from,e.ref,e.checks[0].exitCode]),[['charlie',first,1],['charlie',second,0]]);
    assert.equal(git(origin,'rev-parse','main'),base);
    assert.equal(git(origin,'rev-list','--count',base+'..'+second),'2');
    assert.equal(git(repo,'status','--porcelain'),'');
    record(t,[task],{transport:'https loopback',models:0,workers:2,uniqueFirstClaim:true,ownerOffline:true,first,second,observations:pass.observations,mainUnchanged:true});
  }finally{await Promise.all([...roles].map(d=>d.close()));await f.close();}
});
