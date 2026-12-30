import test from 'node:test';
import assert from 'node:assert/strict';
import { Store, defaults } from '../lib/store.mjs';
import { SlackSource } from '../lib/slack-source.mjs';
import { Service } from '../lib/service.mjs';
import { labProject } from '../lib/board.mjs';

test('Slack adapter · execution waits for cancellation backlog and cannot reuse relay namespace',async t=>{
  const db=new Store(':memory:'), service=new Service(db);
  t.after(()=>service.close());
  await assert.rejects(service.act({action:'save',config:{project:labProject}}),/项目代号/);
  const c={...defaults(),project:'existing',live:true,self:'bravo',autoAccept:true};
  const source=(cfg,fn)=>new SlackSource(db,cfg,{},e=>service.engine.receive(e),fn);
  assert.throws(()=>source({...c,project:labProject},()=>({})),/项目代号/);
  let options;
  service.source=source(c,x=>{options=x;return {start(){},stop(){},send:async()=>{}};});
  let calls=0;
  service.engine.c=service.config=c;
  service.engine.runner=async()=>{calls++;return {verdict:'blocked',summary:'must not run'};};
  const id='T-000000000001';
  const base={from:'alpha',to:'bravo',taskId:id};
  const e={...base,id:'a'.repeat(36),type:'assign',payload:{seq:1,project:c.project,stage:'build',owner:'alpha',
    worker:'bravo',reviewer:'charlie',title:'sample',criteria:'checks',context:'',round:1,ref:'',base:''}};
  options.onStatus({state:'connecting'});
  options.onMessage(e);
  assert.equal(db.task(id).status,'queued');
  service.pump();
  assert.equal(calls,0);
  options.onMessage({...base,id:'b'.repeat(36),type:'state',payload:{seq:2,project:c.project,status:'cancelled',text:'cancel',ref:''}});
  options.onStatus({state:'online'});
  service.pump();
  await service.working;
  assert.equal(calls,0);
  assert.equal(db.task(id).status,'cancelled');
  assert.equal(service.state().relay.tasks.length,0);
});
