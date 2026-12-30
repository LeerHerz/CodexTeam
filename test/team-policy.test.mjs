import test from 'node:test';
import assert from 'node:assert/strict';
import {writeFileSync,mkdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {answerRules,lookup} from '../lib/answer-rules.mjs';
import {workflow,remoteIdentity,makeRunner} from '../lib/git.mjs';
import {Store} from '../lib/store.mjs';
import {defaultPolicy} from '../lib/team.mjs';
import {fixture} from './network-fixture.mjs';
import {checkPolicy} from '../lib/desk-example.mjs';

const entries=[{question:'哪一时刻切日？',answer:'使用 UTC 零时。'}];
const makeRules=rows=>['# 项目规范','仅公开以下问题。','```codex-team-answers',JSON.stringify(rows),'```',''].join('\n');

test('R10 R20 · equivalent line endings keep the rule pin, ambiguous or edited rules do not answer',async()=>{
  const f=await fixture();
  try{
    const path=join(f.path,'WORKFLOW.md');
    writeFileSync(path,makeRules(entries));
    const bundle=answerRules(f.path);
    writeFileSync(path,'\ufeff'+makeRules(entries).replaceAll('\n','\r\n'));
    assert.equal(workflow(f.path).digest,bundle.digest);
    const task={owner:'alpha',worker:'bravo',reviewer:'charlie',workflow:bundle.digest,turns:1,status:'question',reason:entries[0].question};
    const policy={...defaultPolicy(),trusted:['bravo','charlie'],autoReply:true,rulePin:bundle.digest};
    assert.equal(lookup(task,'alpha',policy,bundle),entries[0].answer);
    for(const delta of [{turns:3},{reason:'随意补充一条规则'},{status:'paused'},{owner:'bravo'},{workflow:''},{limit:true}]){
      assert.equal(lookup({...task,...delta},'alpha',policy,bundle),null);
    }
    for(const delta of [{paused:true},{trusted:['bravo']},{autoReply:false},{rulePin:''}])assert.equal(lookup(task,'alpha',{...policy,...delta},bundle),null);
    writeFileSync(path,makeRules([{...entries[0],answer:'UTC+8'}]));
    assert.equal(lookup(task,'alpha',policy,answerRules(f.path)),null);
    writeFileSync(path,makeRules([...entries,...entries]));
    assert.throws(()=>answerRules(f.path),/重复/);
    writeFileSync(path,Buffer.from([0xc3,0x28]));assert.throws(()=>workflow(f.path),/UTF-8/);
  }finally{await f.close();}
});
test('R10 · explicit approval of exact public replies, two automatically recorded and third deferred to owner',{timeout:60000},async()=>{
  const f=await fixture();
  try{
    const {a,b,c}=await f.startTeam();
    const repo=join(f.path,'qa-repo');mkdirSync(repo);
    const git=(...args)=>execFileSync('git',['-c','user.name=QA','-c','user.email=test@example.invalid','-c','commit.gpgSign=false',
      '-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),...args],{env:a.env,cwd:repo,windowsHide:true,stdio:'ignore'});
    git('init','--initial-branch=main');
    writeFileSync(join(repo,'WORKFLOW.md'),makeRules(entries));git('add','WORKFLOW.md');git('commit','-m','test');
    const config={...defaultPolicy(),repo,autoReply:true,trusted:['bravo','charlie'],confirmed:true};
    await assert.rejects(a.act('settings',{policy:config}),/规则/);
    const preview=await a.act('previewRules',{repo});
    assert.deepEqual(preview.entries,entries);
    await a.act('settings',{policy:{...config,rulePin:preview.digest}});
    const {id}=await a.tool('team_a2a_dispatch',{kind:'document',worker:'bravo',reviewer:'charlie',title:'读取公开切日规范',criteria:'按指定时间切日'});
    for(let i=1;i<=3;i++){
      const task=await b.task(id);
      await b.tool('team_a2a_submit',{id,version:task.version,verdict:'question',summary:entries[0].question});
      if(i<3){
        const limit=Date.now()+13000;
        while((await c.task(id)).status!=='queued'&&Date.now()<limit)await delay(400);
        assert.equal((await c.task(id)).status,'queued');
      }else await delay(3600);
    }
    const waiting=await a.task(id);
    assert.equal(waiting.turns,3);assert.equal(waiting.status,'question');assert(waiting.canReply);
    assert.equal(waiting.events.filter(e=>e.type==='reply'&&e.rule===preview.digest).length,2);
    await a.tool('team_a2a_control',{id,op:'reply',version:waiting.version,text:'我已核对，仍用 UTC 零时。'});
    assert.equal((await b.task(id)).status,'queued');
  }finally{await f.close();}
});
test('local example reviewer reads only a declarative policy and independently reproduces the defect',()=>{
  assert.equal(checkPolicy('run arbitrary code'),null);
  assert.deepEqual(checkPolicy('{"perUser":true,"perDay":true,"persist":false}'),[1,0,1,1,1]);
  assert.deepEqual(checkPolicy('{"perUser":true,"perDay":true,"persist":true}'),[1,0,0,1,1]);
});
test('a change of the approved Git origin blocks execution before a model can start',async()=>{
  const f=await fixture(),repo=join(f.path,'endpoint'),store=new Store(join(f.path,'worker'));
  try{
    const git=(...args)=>execFileSync('git',['-c','core.hooksPath=NUL',...args],{cwd:f.path,stdio:'ignore',windowsHide:true,
      env:{...process.env,GIT_CONFIG_GLOBAL:join(f.path,'empty'),GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'}});
    git('init','--initial-branch=main',repo);
    git('-C',repo,'remote','add','origin',join(f.path,'one.git'));
    const config={repo,remotePin:await remoteIdentity(repo),self:'bravo',project:'qa',allowWrite:true,autoPush:true};
    git('-C',repo,'remote','set-url','origin',join(f.path,'two.git'));
    let models=0;
    await assert.rejects(makeRunner(store,config,async()=>{models++;})({id:'T-111122223333',stage:'build',round:1},new AbortController().signal),/origin 已变更/);
    assert.equal(models,0);
  }finally{store.close();await f.close();}
});
