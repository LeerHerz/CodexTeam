import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync,spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, realpathSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join,dirname,basename } from 'node:path';
import { tmpdir } from 'node:os';
import { Store,defaults } from '../lib/store.mjs';
import { LocalBoard,labProject } from '../lib/board.mjs';
import { SharedClient } from '../lib/shared-client.mjs';
import { makeRunner,recoverDelivery } from '../lib/git.mjs';
import { sample } from '../lib/relay-lab.mjs';
import { record } from './evidence.mjs';

const git=(cwd,...args)=>execFileSync('git',[
  '-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),'-c','commit.gpgSign=false',
  '-c','user.name=Relay Fixture','-c','user.email=fixture@example.invalid',...args
],{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
const get=board=>board.list()[0];
const opts={policy:{enabled:true,autoAccept:true},probe:async()=>({auth:'chatgpt',available:true,remaining:78})};
const testFile=`import { reward } from './reward.mjs';
let state={};
const result=[];
result.push(reward(state,'Ada','2026-03-01'));
result.push(reward(state,'Ada','2026-03-01'));
state=JSON.parse(JSON.stringify(state));
result.push(reward(state,'Ada','2026-03-01'));
result.push(reward(state,'Ada','2026-03-02'));
result.push(reward(state,'Bo','2026-03-01'));
console.log(JSON.stringify(result));
if (JSON.stringify(result)!=='[1,0,0,1,1]') process.exitCode=1;`;
const v1=`export function reward(){return 1;}`;
const v2=`export function reward(state,who,day){
  const key=who+' '+day;
  if (state[key]) return 0;
  state[key]=true;
  return 1;
}`;

test('A03/A05/A07 · real Git worktrees, recover a published commit without running twice, independently retest two versions', {timeout:120000},async t=>{
  const tmp=realpathSync(tmpdir());
  const root=mkdtempSync(join(tmp,'ct-relay-git-')), bare=join(root,'origin.git'),worker=join(root,'执行'),reviewer=join(root,'验收');
  const stores=new Set();
  const open=name=>{const s=new Store(join(root,name));stores.add(s);return s;};
  const close=s=>{stores.delete(s);s.close();};
  const old={...process.env};
  for (const key of Object.keys(old)) if (/^GIT_/i.test(key)) delete process.env[key];
  Object.assign(process.env,{GIT_ALLOW_PROTOCOL:'file',GIT_CONFIG_GLOBAL:join(root,'empty.config'),GIT_CONFIG_NOSYSTEM:'1',HOME:root});
  t.after(async()=>{
    for(const s of stores) s.close();
    for(const k of Object.keys(process.env)) if (/^GIT_/i.test(k)||k==='HOME') delete process.env[k];
    for(const [k,v] of Object.entries(old)) if (/^GIT_/i.test(k)||k==='HOME') process.env[k]=v;
    assert.equal(realpathSync(root),root);
    assert.equal(dirname(root),tmp);
    assert.match(basename(root),/^ct-relay-git-[\w-]{6}$/);
    await rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:150});
    assert.equal(existsSync(root),false);
  });
  git(root,'init','--initial-branch=main','--bare',bare);
  git(root,'init','--initial-branch=main',worker);
  writeFileSync(join(worker,'check.mjs'),testFile);
  git(worker,'add','check.mjs');git(worker,'commit','-m','Initial independent checks');
  git(worker,'remote','add','origin',bare);git(worker,'push','origin','main');
  git(root,'clone','--no-local',bare,reviewer);
  const initial=git(bare,'rev-parse','main');
  const board=new LocalBoard(open('shared'));
  const owner=()=>new SharedClient(open('owner'),board.session('alpha','device-a'),{...opts,runner:async()=>assert.fail('owner should be offline')});
  const a=owner();
  const {id}=a.command('create',sample);
  close(a.db);
  const cfg={...defaults(),repo:worker,self:'bravo',project:labProject,allowWrite:true,autoPush:true};
  let builds=0;
  const createWorker=local=>new SharedClient(local,board.session('bravo','device-b'),{
    ...opts,policy:{...opts.policy,allowWrite:true,autoPush:true},
    runner:makeRunner(local,cfg,async({cwd,write})=>{
      assert.equal(write,true);
      assert.notEqual(cwd,worker);
      builds++;
      writeFileSync(join(cwd,'reward.mjs'),builds===1?v1:v2);
      return {verdict:'done',summary:'签到样例版本 '+builds,evidence:'已交付 reward.mjs，等待独立执行 check.mjs'};
    }),recover:recoverDelivery(local,cfg)
  });
  const reviewStore=open('reviewer');
  const observations=[];
  const c=new SharedClient(reviewStore,board.session('charlie','device-c'),{...opts,
    runner:makeRunner(reviewStore,{...cfg,repo:reviewer,self:'charlie',allowWrite:false,autoPush:false},async({cwd,write})=>{
      assert.equal(write,false);
      assert.notEqual(cwd,reviewer);
      const ref=git(cwd,'rev-parse','HEAD');
      const tested=spawnSync(process.execPath,['check.mjs'],{cwd,windowsHide:true,encoding:'utf8',
        env:{SystemRoot:process.env.SystemRoot,TEMP:root,TMP:root}});
      const actual=JSON.parse(tested.stdout);
      observations.push({ref,actual,exit:tested.status});
      return {verdict:tested.status===0?'pass':'fail',summary:'核对签到结果',
        evidence:'预期 [1,0,0,1,1]，实测 '+JSON.stringify(actual),checks:[{name:'node',exitCode:tested.status}]};
    })
  });
  let b=createWorker(open('worker'));
  // Crash after Git hands back its receipt, before the client journals the result.
  const save=b.db.set.bind(b.db);
  b.db.set=(key,value)=>{
    if (key==='attempt' && value?.command) throw Error('simulated restart');
    save(key,value);
  };
  await assert.rejects(b.tick(),/simulated restart/);
  const r1=git(bare,'rev-parse','refs/heads/codex-team/'+id+'/v1/r1');
  assert.equal(get(board).status,'working');
  close(b.db);
  b=createWorker(open('worker'));
  assert.equal(await b.tick(),true);
  assert.equal(get(board).ref,r1);
  assert.equal(builds,1);
  await c.tick();
  assert.equal(get(board).round,2);
  assert.equal(get(board).stage,'build');
  await b.tick();
  const r2=git(bare,'rev-parse','refs/heads/codex-team/'+id+'/v1/r2');
  await c.tick();
  assert.equal(builds,2);
  assert.deepEqual(observations,[{ref:r1,actual:[1,1,1,1,1],exit:1},{ref:r2,actual:[1,0,0,1,1],exit:0}]);
  const returned=owner();returned.sync();
  const final=returned.snapshot()[0];
  assert.equal(final.status,'passed');
  assert.equal(final.ref,r2);
  assert.equal(final.attempts.length,4);
  assert.deepEqual(final.events.filter(e=>e.type==='fail'||e.type==='pass').map(e=>[e.from,e.ref,e.checks[0].exitCode]),
    [['charlie',r1,1],['charlie',r2,0]]);
  assert.equal(git(bare,'rev-list','--count',initial+'..'+r2),'2');
  await t.test('A09 · local permissions only narrow the runner, remote fixture cannot enable writing or pushing',async()=>{
    const policy={enabled:true,paused:false,allowWrite:false,autoPush:false,minRemaining:35};
    const job={...sample,id:'T-ABC123ABCD01',project:labProject,owner:'alpha',stage:'build',revision:1,round:1};
    const check=makeRunner(b.db,cfg,async req=>{
      assert.equal(req.write,false);
      assert.equal(req.minRemaining,35);
      return {verdict:'done',summary:'只读',evidence:'未改动'};
    });
    const signal=new AbortController().signal;
    await assert.rejects(check(job,signal,{...policy,enabled:false}),/授权/);
    await assert.rejects(check({...job,project:'wrong'},signal,policy),/身份或项目/);
    assert.equal((await check(job,signal,policy)).ref,initial);
    const localOnly=makeRunner(b.db,cfg,async req=>{
      assert.equal(req.write,true);
      writeFileSync(join(req.cwd,'fixture.txt'),'local');
      return {verdict:'done',summary:'写入',evidence:'Commit held locally'};
    });
    await assert.rejects(localOnly({...job,revision:2},signal,{...policy,allowWrite:true}),/自动推送已关闭/);
    assert.throws(()=>git(bare,'rev-parse','--verify','refs/heads/codex-team/'+job.id+'/v2/r1'));
  });
  for(const path of [worker,reviewer,bare]) assert.equal(git(path,'rev-parse','main'),initial);
  for(const path of [worker,reviewer]) assert.equal(existsSync(join(path,'reward.mjs')),false);
  t.diagnostic(JSON.stringify({id,initial,builds,observations,status:final.status,round:final.round}));
  record(t,[final],{initial,builds,observations,mainUnchanged:true});
});
