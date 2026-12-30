import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Store, members } from './store.mjs';
import { LocalBoard, labProject, requireState, assignee } from './board.mjs';
import { SharedClient } from './shared-client.mjs';

export const sample={
  title:'每日签到奖励防重复发放',worker:'bravo',reviewer:'charlie',scenario:'signin',
  criteria:'同日重复请求只发放一次奖励。跨天可再次领取，重启后保留进度。'
};
const names={alpha:'Alpha',bravo:'Bravo',charlie:'Charlie'};
const makeRef=s=>createHash('sha256').update(s).digest('hex').slice(0,40);
// This is a fixed fixture, never an evaluator for arbitrary requirements.
export async function simulate(t,signal) {
  signal.throwIfAborted();
  const base=t.base||makeRef(t.id+'-'+t.revision+'-base');
  const ref=makeRef([t.id,t.revision,t.round].join('/'));
  if (t.stage==='build') {
    if (t.scenario==='clarify' && !t.turns && t.round===1)
      return {verdict:'question',summary:'等待业务规则',question:'每日签到按哪个时区切换日期？'};
    if (t.scenario==='blocked') return {verdict:'blocked',summary:'样例缺少输入文件，请修订演练场景后继续。'};
    const signin=t.scenario==='signin';
    return {verdict:'done',base,ref,summary:signin?(t.round===1?'已完成签到奖励发放':'按用户和日期增加幂等校验'):'已生成模拟交付',
      evidence:signin?(t.round===1?'模拟首轮提交包含签到记录和奖励清单。':'模拟返工已覆盖同日重复请求、跨天及重启恢复。'):'模拟执行器已生成样例版本，未修改项目文件。'};
  }
  const fail=t.scenario==='reject'||t.scenario==='signin'&&t.round===1;
  return {verdict:fail?'fail':'pass',ref:t.ref,base:t.base,checked:!fail,
    summary:fail?(t.scenario==='signin'?'同日重复发奖，退回修复':'模拟检查未通过'):(t.scenario==='signin'?'复验通过，奖励只发放一次':'模拟检查通过'),
    evidence:t.scenario==='signin'?(fail?'同一用户连续请求两次。预期发奖 1 次，实际 2 次。':'同日请求两次发奖 1 次。重启后重复请求新增 0 次，次日新增 1 次。均符合预期。'):
      fail?'预期样例断言成功，实际失败。该场景连续四轮失败后转人工。':'样例断言返回成功。未执行真实代码或核验实际需求。',
    checks:[{name:'fixture',exitCode:fail?1:0}]};
}
export function localReason(t,peers) {
  if (t.pending) return '本机已受理，等待同步';
  if (t.status==='passed') return '已独立验收，未合并或发布';
  if (t.status==='draft'||t.status==='cancelled'||t.status==='paused'||t.status==='blocked'||t.status==='question') return t.reason;
  if (t.waitingFor.length) return '等待 '+t.waitingFor.length+' 项前置任务通过';
  const who=names[assignee(t)];
  if (!peers[assignee(t)].online) return '等待 '+who+' 上线';
  if (t.approval) return '等待 '+who+' 本机批准';
  if (t.gate) return t.gate;
  if (t.status==='queued') return '等待 '+who+(t.stage==='review'?' 独立验收':t.round>1?' 返工':' 执行');
  return t.reason || who+' 正在处理';
}

// One UI controls three *test* devices. No path, token, MCP settings or real
// runner can be specified here. The board and each client have separate stores.
export class RelayLab {
  constructor(dir) {
    const open=key=>new Store(dir===':memory:'?dir:join(dir,'relay',key));
    this.store=open('shared');
    this.board=new LocalBoard(this.store);
    this.devices={};
    this.busy=false;
    for (const self of members) {
      const local=open(self);
      const board=dir===':memory:'?this.board:new LocalBoard(open('shared'));
      const source=board.session(self,'lab-'+self);
      const client=new SharedClient(local,source,{
        runner:simulate,probe:async()=>this.quota(self),online:local.get('online',true),
        policy:{enabled:true,autoAccept:false}
      });
      this.devices[self]={local,board,client};
    }
    this.sync();
  }
  quota(self) {
    const quota=this.devices[self].local.get('quota','normal');
    return {auth:quota==='other'?'other':'chatgpt',available:quota!=='unknown',remaining:quota==='unknown'?null:quota==='low'?10:78};
  }
  sync() {
    for (const {client} of Object.values(this.devices)) if (client.online) client.sync();
  }
  state() {
    const peers={}, rows=new Map(this.board.list().map(t=>[t.id,t]));
    for (const [member,{client,local}] of Object.entries(this.devices)) {
      const inbox=client.inbox();
      peers[member]={online:client.online,autoAccept:client.policy.autoAccept,quota:local.get('quota','normal'),
        inbox,pending:client.outbox.length,error:client.online?client.error:'',conflicts:local.get('conflicts',[]).slice(-3)};
      for (const view of client.snapshot()) {
        const t=rows.get(view.id);
        if (!t && !view.version) rows.set(view.id,view);
        if (!t) continue;
        if (view.pending) t.pending=view.pending;
        if (view.local && t.version===view.version) {
          t.approval=view.approval;
          t.gate=view.gate;
        }
      }
    }
    const tasks=[...rows.values()].map(t=>({...t,assignedTo:assignee(t),next:localReason(t,peers),
      demo:true,relay:true,walkthrough:this.store.get('walkthrough:'+t.id,null)}))
      .reverse().sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
    return {project:labProject,peers,tasks,auto:this.store.get('auto',false),busy:this.busy};
  }
  async step(who,id) {
    let count=0;
    for (const k of who?[who]:members) {
      const {client}=this.devices[k];
      if (client.online && await client.tick({only:id})) count++;
    }
    this.sync();
    return count;
  }
  sampleReady() {
    const {alpha:{client:a},bravo:{client:b},charlie:{client:c}}=this.devices;
    requireState([a,b,c].every(x=>x.ready && !x.journal && !x.outbox.length),'请先让三端上线并完成待同步操作');
    requireState(['bravo','charlie'].every(k=>this.devices[k].local.get('quota','normal')==='normal'),'请将 Bravo 和 Charlie 的模拟额度设为正常');
    return {a,b,c};
  }
  async runStage(peer,id) {
    peer.sync();
    const t=peer.snapshot().find(t=>t.id===id);
    requireState(t && assignee(t)===peer.self && t.status==='queued','演练遇到非预期阶段，请查看事件记录');
    // Sample-specific approval. No changes to the device's default policy.
    if (t.approval) peer.command('approve',{id,version:t.version});
    requireState(await peer.tick({only:id}),'样例暂未能执行');
    return t;
  }
  async dependencyDemo() {
    const {a,b,c}=this.sampleReady();
    const create=(title,criteria,worker,reviewer,dependencies=[])=>{
      const {id,status}=a.command('create',{title,criteria,worker,reviewer,dependencies,scenario:'direct'});
      requireState(status==='queued','创建结果待确认，请先核对演练队列');
      return id;
    };
    const art=create('角色素材','角色图和技能图标齐备，尺寸与命名符合约定。','bravo','charlie');
    a.command('pause',{id:art});
    const code=create('技能程序','占位素材下，三个技能都能触发并进入冷却。','charlie','bravo');
    const id=create('资源与代码集成','素材与程序均通过后，核对两个交付版本并独立验收。','bravo','charlie',[art,code]);
    await this.runStage(c,code);
    await this.runStage(b,code);
    a.sync();
    const task=a.cache.find(t=>t.id===id);
    requireState(task?.waitingFor.length===1 && task.waitingFor[0]===art && !task.attempts.length,'依赖状态与预期不符');
    return {id,status:'waiting',art,code};
  }
  async demo() {
    const {a,b,c}=this.sampleReady();
    const {id,status}=a.command('create',sample);
    requireState(status==='queued','样例暂未同步，请稍后核对');
    const trace=[];
    const note=(type,member,text)=>trace.push({at:new Date().toISOString(),type,member,text});
    a.setOnline(false);
    note('offline','alpha','派单后离线');
    try {
      for (const peer of [b,c,b,c]) {
        const t=await this.runStage(peer,id);
        note(t.stage,peer.self,'第 '+t.round+' 轮'+(t.stage==='review'?'验收':'交付'));
      }
      requireState(a.cache.find(t=>t.id===id)?.version===1,'发起端未实际离线');
    } finally {
      a.setOnline(true);
      note('online','alpha','重新上线，补收两轮交付和验收记录');
      this.store.set('walkthrough:'+id,trace);
      this.sync();
    }
    const t=a.cache.find(t=>t.id===id);
    requireState(t?.status==='passed' && t.round===2 && t.events.some(e=>e.type==='fail'),'未收到第二轮通过回执');
    return {id,status:t.status};
  }
  async act(x) {
    requireState(!this.busy,'演练正在运行，请稍后重试');
    this.busy=true;
    try {
      if (x.op==='demo') return await this.demo();
      if (x.op==='dependencies') return await this.dependencyDemo();
      if (x.op==='auto') {
        requireState(typeof x.value==='boolean','自动推进开关无效');
        this.store.set('auto',x.value);
        return {};
      }
      requireState(members.includes(x.member),'请指定演练成员');
      const {client,local}=this.devices[x.member];
      if (x.op==='step') {
        if (x.id!==undefined) {
          const current=this.board.list().find(t=>t.id===x.id);
          requireState(current && assignee(current)===x.member && (x.version===undefined || x.version===current.version),'成员或任务版本已变更，请刷新后重试');
        }
        const count=await this.step(x.member,x.id);
        return {count,message:count?'已推进一个阶段':'没有可执行的阶段，请查看待办、依赖和额度'};
      }
      if (x.op==='device') {
        if (x.quota!==undefined) {
          requireState(['normal','low','unknown','other'].includes(x.quota),'模拟额度无效');
          local.set('quota',x.quota);
          local.set('gates',{});
        }
        if (x.online!==undefined) {
          requireState(typeof x.online==='boolean','在线状态无效');
          local.set('online',x.online);
          client.setOnline(x.online);
        }
        if (x.autoAccept!==undefined) client.configure({autoAccept:x.autoAccept});
        return {};
      }
      return client.command(x.op,x);
    } finally { this.busy=false;this.sync(); }
  }
  async pump() {
    if (this.busy) return;
    if (!this.store.get('auto',false)) {
      for (const {client} of Object.values(this.devices))
        if (client.online && (client.error || client.outbox.length || client.journal?.command)) client.sync();
      return;
    }
    this.busy=true;
    try { await this.step(); }
    finally { this.busy=false; }
  }
  close() {
    for (const {client,local,board} of Object.values(this.devices)) {
      client.halt();
      local.close();
      if (board!==this.board) board.store.close();
    }
    this.store.close();
  }
}
