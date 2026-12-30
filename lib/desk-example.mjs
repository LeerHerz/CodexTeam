// Scoped to an explicitly started sample in the three local studio processes.
// The executor proposes a declarative policy. An independent reviewer checks it
// against actual fixtures. No text from a ticket is ever evaluated as code.
import {randomUUID} from 'node:crypto';
import {requireState as must} from './board.mjs';
const requestSpec={worker:'bravo',reviewer:'charlie',kind:'document',
  title:'三端示例 · 每日签到奖励',
  criteria:'交付 JSON 规则。每人每天只领一次，重启不能重复领，跨日恢复，不同玩家互不影响。'};
const rpc=async(agent,method,params)=>{
  const reply=await agent.wire.call('/a2a',{jsonrpc:'2.0',id:randomUUID(),method,params});
  must(reply.result,'示例请求未完成，请在联调窗口查看任务当前状态');
  return reply.result;
};
function send(agent,message){
  return rpc(agent,'SendMessage',{message:{role:'ROLE_USER',...message},configuration:{returnImmediately:true}});
}
function core(task){return task.metadata.codexTeam;}
function exact(task,job) {
  const t=core(task);
  return t.revision===1&&t.round<=2&&task.contextId===job.contextId&&t.owner==='alpha'&&
    Object.entries(requestSpec).every(([k,v])=>t[k]===v);
}
export async function beginExample(agent){
  must(agent.self==='alpha','示例由 Alpha 发起');
  const contextId=randomUUID();
  const {task}=await send(agent,{messageId:contextId,contextId,parts:[{data:requestSpec}]});
  const job={id:task.id,contextId,until:Date.now()+3*60*1000};
  must(exact(task,job),'示例范围不匹配');
  return job;
}
export async function acceptExample(agent,job){
  const task=await rpc(agent,'GetTask',{id:job.id,historyLength:0});
  must(Number.isSafeInteger(job.until)&&job.until>Date.now()&&job.until<=Date.now()+180000&&exact(task,job),'仅可运行指定的本机示例');
  agent.db.set('example',{id:job.id,contextId:job.contextId,until:job.until});
  return {ready:true};
}
export function checkPolicy(text){
  let x;
  try{x=JSON.parse(text);}catch{return null;}
  if(typeof x?.perUser!=='boolean'||typeof x?.perDay!=='boolean'||typeof x?.persist!=='boolean')return null;
  let cache={};
  const get=(user,day)=>{
    const key=[x.perUser?user:'all',x.perDay?day:'all'].join('|');
    if(cache[key])return 0;
    cache[key]=true;return 1;
  };
  const events=[get('A',1),get('A',1)];
  cache=x.persist?JSON.parse(JSON.stringify(cache)):{};
  events.push(get('A',1),get('A',2),get('B',1));
  return events;
}
export async function advanceExample(agent){
  const job=agent.db.get('example');
  if(!job||!agent.connected)return;
  const stop=()=>agent.db.set('example',null);
  if(job.until<=Date.now())return stop();
  const task=await rpc(agent,'GetTask',{id:job.id,historyLength:2});
  const t=core(task);
  if(!exact(task,job)||['passed','cancelled','question','blocked'].includes(t.status))return stop();
  if(t.status!=='queued'||t.assignedTo!==agent.self||t.waitingFor.length)return;
  let result;
  if(agent.self==='bravo'&&t.stage==='build'){
    // The sample intentionally omits persistence until it receives feedback.
    const rework=t.round===2;
    if(rework&&!task.history.some(e=>e.metadata.event==='fail'&&e.metadata.actor==='charlie'))return stop();
    result={verdict:'done',summary:rework?'根据复核意见保存签到记录':'提交按成员和日期去重的规则',
      body:JSON.stringify({perUser:true,perDay:true,persist:rework}),evidence:rework?'开启持久化，等待验收端重新测试。':'首版只在内存中去重，交由独立端验证。'};
  }else if(agent.self==='charlie'&&t.stage==='review'){
    const artifact=task.artifacts.at(-1),ref=artifact?.parts[1].data.ref;
    const observed=checkPolicy(artifact?.parts[0]?.text),expected=[1,0,0,1,1];
    const valid=JSON.stringify(observed)===JSON.stringify(expected);
    result={verdict:valid?'pass':'fail',ref,checked:true,summary:valid?'五个检查点全部符合':'重启后同一玩家可以重复领取',
      expected:JSON.stringify(expected),observed:observed?JSON.stringify(observed):'规则内容不可用',
      evidence:'独立读取本轮 JSON，依次执行首次领取、同日重复、重启再领、次日领取和另一玩家领取。仅验证示例。'};
  }else return stop();
  await send(agent,{messageId:job.contextId+'-'+t.version,contextId:job.contextId,taskId:job.id,
    parts:[{data:{operation:'handoff',version:t.version,result}}]});
  await agent.sync(true);
}
