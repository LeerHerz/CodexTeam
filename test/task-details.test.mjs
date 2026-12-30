import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './network-fixture.mjs';
import {png} from './asset-sample.mjs';
import {inspectDetailImage} from '../lib/detail-image.mjs';
import {Store} from '../lib/store.mjs';
import {TeamSpace} from '../lib/team-domain.mjs';
import {deliveryBase} from '../lib/board.mjs';
import {taskId} from '../lib/engine.mjs';
import {definitions,fits} from '../lib/team-tools.mjs';

const issue={title:'检查新手引导的虚线框和手指动画',kind:'document',worker:'bravo',reviewer:'charlie'};
const sample=n=>({mimeType:'image/png',data:png(n).toString('base64')});
const photo=sample(1), meta=inspectDetailImage(photo);
const options={timeout:120000};
const create=(space,spec)=>({id:taskId(),action:'create',project:space.project,version:0,eventId:randomUUID(),spec});
const device=self=>({self,device:randomUUID()});

test('Task details · Codex schema keeps title/roles required but permits missing, blank and multiline text',()=>{
  const tools=definitions((name,_,properties,required=[])=>({name,properties,required,type:'object'}));
  const add=tools.find(t=>t.name==='team_a2a_dispatch');
  for(const criteria of [undefined,'',' \n','文字\n和说明'])assert(fits(add,criteria===undefined?issue:{...issue,criteria}));
  for(const bad of [{title:''},{kind:undefined},{criteria:2},{criteria:'a'.repeat(1501)},{reviewer:'qa'}])assert(!fits(add,{...issue,...bad}));
  assert(fits(tools.find(t=>t.name==='team_a2a_plan'),{goal:'界面',items:[{...issue,key:'intro'}]}));
});

test('Task details · commit metadata and bytes atomically, isolate tasks, preserve revision authorship and deduplicate',()=>{
  const db=new Store(':memory:'),space=new TeamSpace(db,'sample');
  const owner=device('alpha'),b=device('bravo'),c=device('charlie');
  try{
    const first=create(space,{...issue,reviewer:'alpha',images:[meta]});
    assert.throws(()=>space.send(owner,first),/缺少/);
    assert.throws(()=>space.send(owner,first,[sample(2)]),/不一致/);
    assert.equal(space.list('alpha').length,0);
    const ack=space.send(owner,first,[photo]);
    assert.deepEqual(space.send(owner,first,[photo]),ack);
    assert.equal(space.list('alpha').length,1);
    const t=space.task('bravo',ack.id);
    assert.equal(t.criteria,'');assert.deepEqual(t.images,[meta]);
    assert.notEqual(deliveryBase(t),deliveryBase({...t,images:[]}));
    assert(!JSON.stringify(t).includes(photo.data));
    const read={id:ack.id,digest:meta.digest};
    assert.deepEqual(space.detailImage(b,read),photo);
    assert.throws(()=>space.detailImage(c,read),/没有找到/);
    assert.throws(()=>space.send(owner,create(space,{...issue,images:[meta]})),/缺少/);
    const other=space.send(owner,create(space,issue));
    assert.throws(()=>space.detailImage(b,{...read,id:other.id}),/没有可访问/);
    const change={...first,version:t.version,action:'revise',eventId:randomUUID(),spec:{...issue,images:[],criteria:'只保留文字'}};
    assert.throws(()=>space.send(owner,{...change,spec:issue}),/请更新/);
    space.send(owner,change);
    assert.deepEqual(space.task('alpha',read.id).images,[]);
    assert.deepEqual(space.detailImage(owner,read),photo);
    assert.deepEqual(space.detailImage(b,read),photo);
    assert.throws(()=>space.detailImage(c,read),/没有可访问/);
  }finally{db.close();}
});

test('Task details · 3 local members, MCP and A2A title-only tasks, image opt-in, revision, reboot and revocation',options,async()=>{
  const f=await fixture();
  try{
    const {host,a,b,c}=await f.startTeam();
    const dispatch=data=>a.tool('team_a2a_dispatch',data);
    const empty=await dispatch(issue);
    assert.equal((await b.task(empty.id)).criteria,'');
    await assert.rejects(dispatch({...issue,images:[photo]}),/确认/);
    const text='图一为对照。\n请核对手指动画。';
    const {id}=await dispatch({...issue,criteria:text,images:[photo,sample(2)],confirmedImages:true});
    const result=await b.tool('team_a2a_get',{id});
    assert.equal(result.task.images.length,2);
    assert.equal(result.task.criteria,text);
    assert(!JSON.stringify(result).includes(photo.data));
    const content=await c.toolContent('team_a2a_get',{id,imageNumber:1});
    assert.equal(content[1].type,'image');assert.equal(content[1].data,photo.data);
    await assert.rejects(b.tool('team_a2a_get',{id,imageNumber:4}),/编号/);
    await a.tool('team_a2a_revise',{id,version:result.task.version,criteria:''});
    const updated=await b.task(id);
    assert.equal(updated.criteria,'');assert.equal(updated.images.length,2);
    await b.tool('team_a2a_submit',{id,version:updated.version,verdict:'done',summary:'已核对',body:'仅供测试',evidence:'本机测试图'});
    const review=await c.task(id);
    await c.tool('team_a2a_submit',{id,version:review.version,verdict:'pass',summary:'通过',ref:review.ref,checked:true,expected:'对应示例图',observed:'一致',evidence:'核对两张图'});
    assert.equal((await a.task(id)).status,'passed');
    const rpc=await a.a2a('SendMessage',{message:{messageId:randomUUID(),role:'ROLE_USER',parts:[{data:issue}]},configuration:{returnImmediately:true}});
    assert.equal(rpc.result.task.metadata.codexTeam.criteria,'');
    const data=(await b.call()).team.device;
    await host.stop();
    const again=await f.boot('hub');
    await b.refresh();
    assert.deepEqual(await b.act('detailImage',{id,digest:meta.digest}),photo);
    await again.act('revoke',{device:data.device,code:data.code,confirmed:true});
    await assert.rejects(b.act('detailImage',{id,digest:meta.digest}),/撤销|授权|获准/);
  }finally{await f.close();}
});

test('Task details · an offline image draft survives restart and reaches the peer without embedding bytes in sync',options,async()=>{
  const f=await fixture();
  try{
    const {host,a,b}=await f.startTeam();
    await host.act('stopHost',{confirmed:true});
    await a.refresh();
    const {id}=await a.act('create',{...issue,images:[photo]});
    assert.equal((await a.call()).team.pending,1);
    assert.deepEqual(await a.act('detailImage',{id,digest:meta.digest}),photo);
    await a.stop();
    const again=await f.boot('alpha');
    await host.act('startHost',{confirmed:true});
    await again.refresh();
    const task=await b.task(id);
    assert.equal(task.images.length,1);assert.equal(task.images[0].digest,meta.digest);
    assert(!JSON.stringify((await b.call()).team).includes(photo.data));
    assert.deepEqual(await b.act('detailImage',{id,digest:meta.digest}),photo);
    assert.equal((await again.call()).team.pending,0);
  }finally{await f.close();}
});
