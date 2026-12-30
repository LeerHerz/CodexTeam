// A2A 1.0 JSON-RPC binding. This is a task service, not an unrestricted
// prompt runner. The caller cannot select its own identity, change a device's
// local policy, approve Codex, read a personal archive or publish a branch.
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {members} from './store.mjs';
import {terminal} from './board.mjs';
import {taskId} from './engine.mjs';
import pkg from '../package.json' with {type:'json'};

export function card(origin) {
  return {name:'Codex Team',description:'Agent 审批、分工、独立验收与跨设备接力。发送结构化需求，按任务查询交付和复验记录。',
    supportedInterfaces:[{url:origin+'/a2a',protocolBinding:'JSONRPC',protocolVersion:'1.0'}],
    version:pkg.version,capabilities:{streaming:false,pushNotifications:false,extendedAgentCard:false},
    defaultInputModes:['text/plain','application/json'],defaultOutputModes:['text/plain','application/json'],
    securitySchemes:{device:{httpAuthSecurityScheme:{scheme:'Bearer',description:'仅限主机已核对的独立设备'}}},
    securityRequirements:[{schemes:{device:{list:[]}}}],
    skills:[{id:'delegate',name:'委派与独立验收',description:'在 data 中提供 title、worker 和 reviewer。详情描述 criteria 选填，kind 默认 document，代码任务须通过本机授权。',
      tags:['task','delegate','review','handoff']},
      {id:'discuss',name:'需求讨论',description:'对已有任务提交澄清、回复、非代码交付和验收结论。',tags:['clarify','evidence']}]};
}
const states={passed:'COMPLETED',cancelled:'CANCELED',working:'WORKING',reviewing:'WORKING',blocked:'INPUT_REQUIRED',
  paused:'INPUT_REQUIRED',question:'INPUT_REQUIRED',queued:'SUBMITTED'};
export const taskState=t=>'TASK_STATE_'+(states[t.status]||'SUBMITTED');
const context=t=>t.contextId||t.id;
function asMessage(t,e) {
  const role=['create','reply','revise'].includes(e.type)||e.noteId&&e.from===t.owner?'ROLE_USER':'ROLE_AGENT';
  return {role,messageId:e.noteId||e.id,taskId:t.id,contextId:context(t),parts:[{text:[e.text,e.evidence].filter(Boolean).join('\n')}],
    metadata:{actor:e.from,event:e.type||'note',at:e.at,round:e.round||t.round}};
}
function view(t,historyLength,include=true) {
  const messages=[...t.events,...t.notes].sort((a,b)=>a.at.localeCompare(b.at)).map(e=>asMessage(t,e));
  const result={id:t.id,contextId:context(t),status:{state:taskState(t),timestamp:t.updatedAt,message:messages.at(-1)},
    metadata:{codexTeam:{title:t.title,criteria:t.criteria,imageCount:t.images?.length||0,kind:t.kind,owner:t.owner,worker:t.worker,reviewer:t.reviewer,
      stage:t.stage,assignedTo:t.assignedTo,status:t.status,reason:t.reason,revision:t.revision,round:t.round,version:t.version,
      dependencies:t.dependencies,waitingFor:t.waitingFor,workflow:t.workflow}}};
  if(historyLength!==0)result.history=historyLength===undefined?messages:messages.slice(-historyLength);
  if(include)result.artifacts=t.events.filter(e=>e.type==='done'&&e.revision===t.revision).map(e=>({
    artifactId:e.id,name:'交付 · 第 '+e.round+' 轮',parts:[{text:e.body||e.text},{data:{ref:e.ref,base:e.base,evidence:e.evidence,
      round:e.round,revision:e.revision,accepted:t.status==='passed'&&e.ref===t.ref,...(e.run?{run:e.run}:{}),
      ...(e.material?{material:e.material}:{}),...(e.checks?{checks:e.checks}:{})}}]}));
  return result;
}
const fail=(code,message)=>{throw Object.assign(Error(message),{rpc:code});};
const check=(value,label='请求参数无效')=>{if(!value)fail(-32602,label);};
const object=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const guardLen=v=>check(v===undefined||Number.isInteger(v)&&v>=0,'historyLength 需要是非负整数');
function get(space,device,id) {
  try{return space.task(device.self,id);}catch{fail(-32001,'未找到该任务');}
}
function list(space,d,p) {
  const size=p.pageSize??50;
  check(Number.isInteger(size)&&size>0&&size<=100,'pageSize 必须为 1–100');
  check(p.includeArtifacts===undefined||typeof p.includeArtifacts==='boolean');
  check(!p.status||[...Object.values(states),'AUTH_REQUIRED','FAILED','REJECTED'].some(k=>'TASK_STATE_'+k===p.status));
  const since=p.statusTimestampAfter?Date.parse(p.statusTimestampAfter):0;
  check(Number.isFinite(since));
  let rows=space.list(d.self).filter(t=>(!p.status||p.status===taskState(t))&&(!p.contextId||context(t)===p.contextId)&&Date.parse(t.updatedAt)>=since)
    .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||b.id.localeCompare(a.id));
  if(p.pageToken){
    check(typeof p.pageToken==='string'&&p.pageToken.length<=200);
    let cursor;
    try{cursor=JSON.parse(Buffer.from(p.pageToken,'base64url').toString());}catch{fail(-32602,'无效分页标记');}
    check(Array.isArray(cursor)&&typeof cursor[0]==='string'&&typeof cursor[1]==='string');
    rows=rows.filter(t=>t.updatedAt<cursor[0]||t.updatedAt===cursor[0]&&t.id<cursor[1]);
  }
  const last=rows[size-1],nextPageToken=rows.length>size?Buffer.from(JSON.stringify([last.updatedAt,last.id])).toString('base64url'):'';
  return {tasks:rows.slice(0,size).map(t=>view(t,p.historyLength,p.includeArtifacts===true)),pageSize:size,nextPageToken};
}
function submit(space,d,p) {
  const m=p.message;
  check(object(m)&&typeof m.messageId==='string'&&m.messageId.trim()&&m.messageId.length<=118&&m.role==='ROLE_USER'&&Array.isArray(m.parts)&&m.parts.length>0);
  check(m.contextId===undefined||typeof m.contextId==='string'&&m.contextId.length<=128);
  if(m.parts.some(v=>!object(v)||(typeof v.text==='string')===object(v.data)||v.url!==undefined||v.raw!==undefined))
    fail(-32005,'仅接收文字和结构化数据。素材须走授权传输。');
  const data=Object.assign(Object.create(null),p.metadata?.codexTeam,m.metadata?.codexTeam,...m.parts.map(v=>v.data||{}));
  const text=m.parts.filter(v=>typeof v.text==='string').map(v=>v.text).join('\n').trim();
  if(data.images!==undefined)fail(-32005,'任务图片请在本机任务编辑器中添加。');
  if(!m.taskId && !(data.worker&&data.reviewer&&(text||data.title))) {
    return {message:{messageId:randomUUID(),contextId:m.contextId||randomUUID(),role:'ROLE_AGENT',
      parts:[{text:'请提供需求标题和不同的执行者与验收者。详情描述可留空。'},
      {data:{required:['title','worker','reviewer'],members,kinds:['code','document','asset','build']}}]}};
  }
  const ack=space.once(d,'a2a:'+m.messageId,{message:m,parameters:p.metadata?.codexTeam},()=>{
    const eventId=randomUUID(),project=space.project;
    if(!m.taskId) {
      const id=taskId();
      const spec={...data,title:data.title||text,contextId:m.contextId||randomUUID()};
      return space.send(d,{action:'create',eventId,id,project,version:0,spec});
    }
    const t=get(space,d,m.taskId);
    check(!m.contextId||context(t)===m.contextId,'上下文与任务不一致');
    if(terminal(t))fail(-32004,'任务已结束，请发起新需求');
    let action=data.operation||'note';
    if(action==='note')return space.note(d,{id:t.id,eventId,text,replyTo:data.replyTo});
    check(data.version===t.version,'任务版本已变化，请先读取最新详情');
    check(['reply','handoff'].includes(action),'不支持修改本机权限或控制其他成员的执行');
    const cmd={id:t.id,eventId,project,action,version:t.version};
    if(action==='reply')cmd.text=text;
    else {
      check(t.kind!=='build'||['question','blocked'].includes(data.result?.verdict),'构建只能从已登记本机证据的成员客户端提交');
      cmd.result=data.result;
    }
    return space.send(d,cmd);
  });
  return {task:view(get(space,d,ack.id),p.configuration?.historyLength)};
}
export async function a2a(space,d,request,{version,alive=()=>true,authorized=()=>true}={}) {
  const id=typeof request?.id==='string'||Number.isSafeInteger(request?.id)?request.id:null;
  const reply={jsonrpc:'2.0',id};
  try{
    if(version!=='1.0')fail(-32009,'请指定 A2A-Version 1.0');
    if(request?.jsonrpc!=='2.0'||id===null||typeof request.method!=='string')fail(-32600,'无效 JSON-RPC 请求');
    const p=request.params??{};
    check(object(p)&&!p.tenant);
    guardLen(p.historyLength);
    switch(request.method){
      case 'GetTask':reply.result=view(get(space,d,p.id),p.historyLength);break;
      case 'ListTasks':reply.result=list(space,d,p);break;
      case 'CancelTask':{
        const t=get(space,d,p.id);
        if(t.owner!==d.self||terminal(t))fail(-32002,'仅发起人可以取消未结束任务');
        space.send(d,{id:t.id,version:t.version,action:'cancel',project:t.project,eventId:randomUUID()});
        reply.result=view(get(space,d,t.id),p.historyLength);
        break;
      }
      case 'SendMessage':{
        const c=p.configuration||{};
        check(object(c)&&[true,false,undefined].includes(c.returnImmediately));guardLen(c.historyLength);
        if(c.pushNotificationConfig)fail(-32003,'未启用回调通知');
        if(c.acceptedOutputModes?.length&&!c.acceptedOutputModes.some(x=>['text/plain','application/json','*/*'].includes(x)))fail(-32005,'不支持指定输出类型');
        reply.result=submit(space,d,p);
        while(!c.returnImmediately && ['TASK_STATE_WORKING','TASK_STATE_SUBMITTED'].includes(reply.result.task?.status.state)){
          await delay(500);
          if(!alive()||!authorized())fail(-32004,'已中止等待');
          reply.result={task:view(get(space,d,reply.result.task.id),c.historyLength)};
        }
        break;
      }
      case 'GetExtendedAgentCard':fail(-32007,'没有扩展名片');break;
      case 'SubscribeToTask':case 'SendStreamingMessage':fail(-32004,'不提供流式响应，请使用 GetTask');break;
      default:
        if(request.method.includes('PushNotification'))fail(-32003,'未启用回调通知');
        fail(-32601,'未知方法');
    }
    return reply;
  }catch(e){
    return {jsonrpc:'2.0',id,error:{code:e.rpc||-32602,message:e.rpc||e.code==='CONFLICT'?e.message.slice(0,250):'请求无效，请核对任务与参数'}};
  }
}
