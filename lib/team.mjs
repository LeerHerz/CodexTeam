// Desktop-only administration and local policy. Nothing under this API is
// mounted on the team listener. MCP tools below expose a narrower allow-list.
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {Store,members,opaque,winSecret} from './store.mjs';
import {TeamHub} from './hub.mjs';
import {NetworkAgent} from './network-agent.mjs';
import {verifyRepo,makeRunner,recoverDelivery,workflow,remoteIdentity} from './git.mjs';
import {probeCodex} from './codex.mjs';
import {requireState as must,sharedText} from './board.mjs';
import {Wire,parseLink,sum,pairingId} from './transport.mjs';
import {PersonalVault,inspectOriginal} from './vault.mjs';
import {checkPayload} from './grants.mjs';
import {recordProof,evidenceRoot,folderProof} from './proof.mjs';
import {Studio,seat} from './studio.mjs';
import {beginExample,acceptExample,advanceExample} from './desk-example.mjs';
import {answerRules,clarify} from './answer-rules.mjs';
import {fetchDetailImage} from './task-images.mjs';

export const defaultPolicy=()=>({enabled:false,autoAccept:false,paused:false,allowWrite:false,autoPush:false,
  minRemaining:10,trusted:[],repo:'',instructions:'',autoReply:false,rulePin:'',remotePin:'',proofFolder:''});
function checked(input) {
  const x={...defaultPolicy()};
  for(const field of ['enabled','paused','autoAccept','allowWrite','autoPush']){
    must(typeof input[field]==='boolean','本机授权缺少确认项');x[field]=input[field];
  }
  must(Number.isInteger(input.minRemaining)&&input.minRemaining>=10&&input.minRemaining<=90,'额度保留线必须为 10–90%');
  must(Array.isArray(input.trusted)&&input.trusted.every(v=>members.includes(v)),'请选择可信成员');
  must(!x.autoAccept||input.trusted.length>0,'自动接单需要指定可信成员');
  x.autoReply=input.autoReply===true;
  must(!x.autoReply||input.trusted.length>0,'规则答复需要指定可信成员');
  must(!x.autoPush||x.allowWrite,'推送还需允许写入隔离工作树');
  must(typeof input.repo==='string'&&input.repo.length<=1024,'请检查仓库路径');
  x.trusted=[...new Set(input.trusted)];x.minRemaining=input.minRemaining;
  x.repo=input.repo.trim();
  if(input.proofFolder){
    must(typeof input.proofFolder==='string'&&input.proofFolder.length<=1024&&input.confirmProofFolder===true,
      '请在本机确认构建证据目录');
    x.proofFolder=evidenceRoot(input.proofFolder.trim());
  }
  x.instructions=input.instructions?sharedText(input.instructions,1200,'本机偏好'):'';
  return x;
}
function access(profile) {
  const {self,device,label,code,target}=profile;
  return {self,device,label,code,team:target.team,host:target.host,port:target.port};
}
export class DesktopTeam {
  constructor(db,{legacyBusy=()=>false,legacyLive=()=>false,probe=probeCodex,runner,recover}={}) {
    this.db=db;this.dir=join(db.dir,'a2a');this.legacyBusy=legacyBusy;this.legacyLive=legacyLive;
    this.hub=new TeamHub(db.dir===':memory:'?':memory:':join(this.dir,'hub'));
    this.studio=new Studio(db);
    this.probe=probe;this.runner=runner;this.recover=recover;
    this.next=0;this.closed=false;this.error='';
    this.init=this.restore().catch(()=>this.error='团队服务未能恢复，请检查本机 Windows 用户和数据目录');
  }
  async restore() {
    await this.hub.resume();
    const profile=this.db.get('a2a-device');
    if(profile)this.attach(profile);
  }
  attach(profile) {
    this.profile=profile;
    const secret=winSecret(profile.protected,false);
    const wire=new Wire(profile.target,secret);
    const store=new Store(join(this.dir,'devices',profile.device));
    this.vault=new PersonalVault(store);
    const config=()=>({...this.agent.policy,project:this.agent.project,self:profile.self});
    this.agent=new NetworkAgent(store,wire,profile,{
      policy:defaultPolicy(),probe:()=>this.probe(),busy:()=>this.legacyBusy()||this.legacyLive(),
      check:async t=>{
        if(this.runner)return '';
        try{
          const c=config();
          if(!c.repo)return '请先绑定本机 Git 项目';
          if(!c.remotePin||await remoteIdentity(c.repo)!==c.remotePin)return 'Git origin 已变化，请重新核对本机授权';
          if(workflow(c.repo).digest!==t.workflow)return '项目规则摘要不匹配，请核对 WORKFLOW.md';
          if(c.autoPush&&!c.allowWrite)return '请核对本机推送授权';
          return '';
        }catch{return '请核对本机工作流与仓库配置';}
      },
      runner:this.runner||((t,signal,p)=>makeRunner(store,config())(t,signal,p)),
      recover:this.recover||((t,signal)=>recoverDelivery(store,config())(t,signal))
    });
  }
  async join({link,self,label},local=false) {
    must(!this.profile&&!this.joining,'本机已绑定团队，重新配置前请先断开');
    must(members.includes(self),'请选择本机成员身份');
    const target=parseLink(link);
    const name=sharedText(label,42,'本机昵称');
    this.joining=true;
    const device=randomUUID(),secret=opaque(),verifier=sum(secret);
    const wire=new Wire(target,secret);
    try{
      const data={device,self,verifier,team:target.team,label:name};
      const profile={target,device,self,label:name,code:pairingId(self,device,verifier),protected:winSecret(secret,true),approved:local};
      if(local){
        must(link===this.hub.config,'本机项目地址不匹配');
        this.hub.invite(self);this.hub.enroll(data);
        this.hub.authorize(device,profile.code,true);
      }else{
        const result=await wire.call('/enroll',data,{auth:false});
        must(result.code===profile.code,'配对码不匹配，请重新申请');
      }
      this.db.set('a2a-device',profile);
      this.attach(profile);
      await this.update(true);
      return access(profile);
    }finally{wire.close();this.joining=false;}
  }
  async update(force=false) {
    const agent=this.agent;
    if(!agent)return;
    await agent.sync(force);
    if(agent.connected&&!this.profile.approved){
      this.profile.approved=true;this.db.set('a2a-device',this.profile);
    }
    if(agent.connected)this.error='';
  }
  state() {
    const agent=this.agent;
    const studio=this.studio.state();
    if(!agent)return {host:this.hub.state(),error:this.error,paired:false,studio};
    return {...agent.state(),paired:true,device:access(this.profile),host:this.hub.state(),studio,
      vault:this.vault.state(),localError:this.error};
  }
  pump() {
    if(!this.closed&&!seat)this.studio.pump();
    if(this.closed||!this.agent||this.work||Date.now()<this.next)return;
    this.next=Date.now()+2400;
    this.work=this.cycle().catch(()=>{this.error='本机团队任务暂时未同步，请检查授权或工作目录';})
      .finally(()=>this.work=null);
  }
  async cycle() {
    const agent=this.agent;
    if(seat){
      await this.update();
      if(agent.connected&&['bravo','charlie'].includes(seat))await advanceExample(agent);
      return;
    }
    if(agent.pairing||this.legacyLive()||!agent.policy.enabled||agent.policy.paused||agent.active)await this.update();
    else await agent.tick();
    if(!this.closed&&agent===this.agent&&!this.legacyLive())await clarify(agent);
  }
  async settings(raw) {
    const agent=this.agent;
    must(raw?.confirmed===true,'需要在本机确认这些授权');
    const policy=checked(raw);
    if(policy.repo)policy.repo=await verifyRepo(policy.repo,this.dir,policy.autoPush);
    if(policy.repo)policy.remotePin=await remoteIdentity(policy.repo);
    if(policy.autoReply){
      must(policy.repo&&agent.connected,'请先连接团队并绑定包含公开问答的 Git 仓库');
      const {digest}=answerRules(policy.repo);
      must(raw.rulePin===digest,'项目规则已更改，请重新核对答复范围');
      policy.rulePin=digest;
    }
    must(!policy.enabled||policy.repo,'启用代码执行须先指定可信 Git 仓库');
    must(!policy.enabled||!this.legacyLive(),'请先关闭旧版真实协作，避免本机同时接收两处模型任务');
    if(agent.policy.repo!==policy.repo)must(!agent.journal&&!agent.active&&
      !agent.snapshot().some(t=>t.kind==='code'&&t.local&&['working','reviewing'].includes(t.status)),
      '有未核对的执行现场，请先停止并核对再切换项目');
    must(!policy.enabled||agent.connected,'设备未连上已授权团队，无法开启接单');
    if(agent.active)agent.halt();
    if(agent.policy.repo!==policy.repo||agent.policy.remotePin!==policy.remotePin||policy.allowWrite!==agent.policy.allowWrite||policy.autoPush!==agent.policy.autoPush)
      agent.db.set('approvals',{});
    agent.configure(policy);agent.next=0;this.next=0;
    return {saved:true};
  }
  async leave(confirmed) {
    must(confirmed===true,'请确认断开本机');
    const agent=this.agent;
    must(agent&&!agent.busy&&!agent.outbox.length&&!agent.journal&&!agent.active,'请先处理待同步或执行中的工作');
    agent.configure({enabled:false,paused:true,autoAccept:false,autoReply:false});
    this.agent=null;
    await this.work;
    await agent.close();agent.db.close();
    this.profile=null;this.vault=null;this.db.set('a2a-device',null);
    return {local:true};
  }
  async assets(input) {
    const {action,id}=input;
    const a=this.agent;
    if(action==='localPreview')return this.vault.prepare(input.number,'preview');
    if(action==='index')return this.vault.index(input);
    if(action==='unbind'){
      must(input.confirmed===true,'请先确认取消本机目录绑定');
      this.vault.unbind();return {unbound:true};
    }
    await this.update(true);
    must(a.connected,'请先连接团队');
    const eventId=input.eventId||randomUUID();
    let x={action,id,eventId};
    if(action==='request') {
      const {task,owner,scope,purpose,query,preview,numbers}=input;
      Object.assign(x,{task,owner,scope,purpose,query,preview,numbers});
    }else if(action==='grant'){
      const req=a.exchange.requests.find(t=>t.id===id&&t.owner===a.self&&t.status==='pending');
      must(req&&input.confirmed===true,'只可处理本人待审批的请求');
      const items=await this.vault.outgoing(req,input.numbers);
      Object.assign(x,{items,minutes:input.minutes,confirmed:true});
    }else if(action==='decline'||action==='revoke') {
      must(input.confirmed===true,'需要本机主人确认');
      x.response=input.response;
    }else if(action==='select'){
      Object.assign(x,{choices:input.choices,reason:input.reason});
    }else if(action==='get'){
      const t=a.exchange.requests.find(t=>t.id===id&&t.to===a.self&&t.status==='granted');
      const file=await a.request('assets',{action,id,number:input.number});
      must(t&&t.scope===file.scope&&t.items.some(i=>i.number===file.number&&i.digest===file.digest),'接收的文件与本次授权版本不符');
      const raw=checkPayload(file,file.scope);
      if(file.scope==='original'){
        const image=await inspectOriginal(raw,file.number,file.name);
        await a.request('assets',{action:'verified',id,number:file.number,digest:file.digest,image});
      }
      return file;
    }else must(false,'未知资料操作');
    const result=await a.request('assets',x);
    await this.update(true);
    return result;
  }
  async act(x) {
    await this.init;
    must(!this.closed,'本机服务正在退出');
    const {op}=x;
    if(op==='studio')return this.studio.act(x);
    if(seat){
      if(op==='example'){
        must(this.agent?.connected&&this.profile?.target?.team==='local-studio'&&this.profile.target.host==='127.0.0.1','请先准备本机三端联调');
        return seat==='alpha'?beginExample(this.agent):acceptExample(this.agent,x.job);
      }
      must(!['settings','leave','proof','previewRules'].includes(op),'隔离联调不接入真实项目、模型或登录');
      if(op==='host')must(seat==='hub'&&x.host==='127.0.0.1'&&x.standalone===true,'联调只在本机运行');
      if(op==='join')must(seat===x.self&&parseLink(x.link).host==='127.0.0.1','联调设备只能加入本机项目');
      if(op==='assets')must(!['index','grant'].includes(x.payload?.action),'请在正式成员窗口管理本机授权');
    }
    if(op==='host'){
      must(x.confirmed===true && (x.standalone===true||(!this.agent&&members.includes(x.self))),'请核对主机范围和成员');
      const state=await this.hub.setup(x);
      if(!x.standalone)await this.join({link:state.link,self:x.self,label:x.label||'主机成员'},true);
      return {team:state.team,link:state.link};
    }
    if(op==='startHost'||op==='stopHost'){
      must(x.confirmed===true,'请确认主机状态变更');
      if(op==='startHost')await this.hub.start();else await this.hub.stop();
      return {live:this.hub.live};
    }
    if(op==='invite'){must(x.confirmed===true,'请确认开放配对');return this.hub.invite(x.self);}
    if(op==='authorize'||op==='revoke'){
      must(x.confirmed===true&&x.device!==this.profile?.device,'请核对设备，不能在此撤销当前主机自己');
      return this.hub.authorize(x.device,x.code,op==='authorize');
    }
    if(op==='join'){must(x.confirmed===true,'请确认团队地址');return this.join(x);}
    if(op==='refresh'){await this.update(true);return {connected:!!this.agent?.connected};}
    const a=this.agent;
    must(a,'请先创建团队或加入已有团队');
    if(op==='leave')return this.leave(x.confirmed);
    if(op==='settings')return this.settings(x.policy);
    if(op==='previewRules')return answerRules(await verifyRepo(x.repo,this.dir,false));
    if(op==='pauseDevice') {
      must(typeof x.paused==='boolean','请选择暂停或恢复');
      a.configure({paused:x.paused});return {paused:x.paused};
    }
    if(op==='markRead')return a.markRead(x.key);
    if(op==='detailImage')return fetchDetailImage(a,x.id,x.digest);
    if(op==='assets')return this.assets(x.payload);
    if(op==='proof')return recordProof(a.db,x,a.snapshot().find(t=>t.id===x.id));
    if(op==='rpc'){
      must(a.connected,'设备未获准');
      return a.wire.call('/a2a',x.packet,{timeout:55000});
    }
    must(['create','plan','note','approve','handoff','reply','pause','cancel','resume','retry','revise'].includes(op),'未知协作操作');
    const job=a.snapshot().find(t=>t.id===x.id);
    if(op==='handoff'){
      must(job?.canSubmit,'本机没有等待交付的相应任务');
      const {run,proofId,localRun,...fields}=x.result||{};
      if(localRun!==undefined){
        must(!proofId&&!run&&job.kind==='build'&&['done','pass','fail'].includes(fields.verdict)&&job.version===x.version,
          '本机证据仅用于当前版本构建交付或复核，请勿同时指定已有记录');
        must(job.stage==='review'?fields.verdict!=='done'&&fields.ref===job.ref:fields.verdict==='done','请核对交付版本与本轮角色');
      }
      if(job.kind==='build'&&['done','pass','fail'].includes(fields.verdict)){
        const policy=a.policy;
        if(localRun)must(a.connected&&!policy.paused&&!seat,'请先连接正式团队并恢复本机执行');
        const proof=localRun?await folderProof(a.db,policy.proofFolder,localRun,job):a.db.get('proof:'+proofId);
        if(localRun)must(this.agent===a&&a.policy===policy&&a.connected&&!this.closed,'本机授权或连接已变化，请重新核对');
        must(proof&&proof.task===job.id&&proof.version===job.version,'请先为当前任务登记本机运行证据');
        fields.run=proof.run;
      }
      x={...x,result:fields};
    }
    if(op==='approve')must(job?.kind==='code','只有代码接单需要本机执行授权');
    if(op==='create'||op==='revise'||op==='plan'){
      const digest=a.policy.repo?workflow(a.policy.repo).digest:'';
      x={...x,workflow:digest,scenario:'direct'};
      if(op==='create')x.contextId=randomUUID();
      if(op==='revise'){
        must(job?.kind && (!x.kind||x.kind===job.kind),'修订不能改变交付类型');
        x.kind=job.kind;
      }
    }
    const result=await a.command(op,x);
    this.next=0;
    return result;
  }
  async close() {
    this.closed=true;
    await this.init;
    await this.studio.polling;
    this.agent?.halt();
    await Promise.allSettled([this.work]);
    if(this.agent){await this.agent.close();this.agent.db.close();}
    await this.hub.close();
  }
}
