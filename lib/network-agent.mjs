import {randomUUID} from 'node:crypto';
import {sharedText,requireState as must,assignee} from './board.mjs';
import {SharedClient,guardQuota,publicResult} from './shared-client.mjs';
import {summary} from './team-domain.mjs';
import {sum} from './transport.mjs';
import {enqueueWithImages,imagePayload} from './task-images.mjs';

const retryHint='团队暂时不可达，保留本机队列并自动重连';
const unit=v=>typeof v==='string'&&v.length<=200;
const priority=(a,b)=>b.priority-a.priority||a.createdAt.localeCompare(b.createdAt);
export const namespace=target=>'a2a.'+sum(target.team).slice(0,20);
function response(x) {
  const {verdict,ref,checked,run}=x||{};
  must(['done','fail','pass','question','blocked'].includes(verdict),'请选择交付、验收、澄清或受阻');
  const r={verdict,summary:sharedText(x.summary,720,'本次结论')};
  if(verdict==='question'||verdict==='blocked')return r;
  r.evidence=sharedText(x.evidence,1500,'核对依据');
  if(verdict==='done')r.body=sharedText(x.body,8000,'交付正文');
  else {
    must(unit(ref)&&/^[a-f0-9]{64}$/.test(ref),'请明确本次核验的交付指纹');
    r.ref=ref;r.checked=checked===true;
    r.expected=sharedText(x.expected,600,'预期');
    r.observed=sharedText(x.observed,900,'实测');
  }
  if(run)r.run=run;
  if(x.assetRequest)r.assetRequest=sharedText(x.assetRequest,64,'原图授权记录');
  return r;
}

// All remote mutations use an immutable, durable packet and receipt. The
// scheduler never holds the local serialization queue during a model turn.
export class NetworkAgent extends SharedClient {
  constructor(store,wire,profile,{runner,probe,recover,clock=Date.now,policy={},check=()=>'',busy=()=>false}={}) {
    const source={kind:'shared',project:namespace(wire.target),self:profile.self,device:profile.device,leaseMs:60000};
    super(store,source,{runner,probe,recover,clock,policy});
    this.wire=wire;this.check=check;this.otherBusy=busy;
    this.peers={};
    this.exchange={requests:[],selections:[],audit:[]};
    this.last=0;this.next=0;this.queue=Promise.resolve();this.stopped=false;
    this.pairing=profile.approved!==true;
  }
  exclusive(fn) {
    const step=this.queue.then(()=>{must(!this.stopped,'客户端已停止');return fn();});
    this.queue=step.catch(()=>{});
    return step;
  }
  get connected(){return !this.stopped&&this.last>0&&!this.error&&!this.pairing;}
  get ready(){return this.connected&&super.ready;}
  approved(t) {
    const permitted=this.policy.trusted?.includes(t.owner);
    return !!this.db.get('approvals',{})[t.id+':'+t.version]||
      this.policy.autoAccept&&!!permitted;
  }
  snapshot(){
    return super.snapshot().map(t=>{
      if(!t.kind||t.kind==='code')return t;
      return {...t,approval:false,gate:'',canSubmit:t.status==='queued'&&t.local&&!t.waitingFor.length&&!t.pending};
    });
  }
  state() {
    const tasks=this.snapshot();
    const notices=[];
    const notify=(key,kind,title,text,id,stamp)=>notices.push({key,kind,title,text,id,stamp});
    for(const t of tasks){
      const event=t.events.at(-1),v=t.version;
      const add=(k,text)=>notify(t.id+'/'+k+'/'+v,k,t.title,text,t.id,t.updatedAt);
      if(t.pending)add('sync','待同步到团队');
      else if(t.canReply||t.limit&&t.owner===this.self)add('reply',t.reason);
      else if(t.canRetry||t.gate)add('blocked',t.gate||t.reason);
      else if(t.approval)add('approve','需本人批准本机 Codex 调用');
      else if(t.canSubmit)add(t.stage==='build'?'deliver':'review',t.stage==='build'?'等待本机交付':'等待独立核验交付版本');
      else if(t.local&&t.status==='queued'&&t.kind==='code'&&!t.waitingFor.length&&!this.policy.enabled)add('blocked','本机尚未开启代码执行，需本人授权');
      else if(t.owner===this.self&&t.status==='passed')add('complete',event?.text||'任务完成');
      const lastNote=t.notes?.at(-1);
      if(lastNote && lastNote.from!==this.self)
        notify(lastNote.noteId,'note',t.title,lastNote.text,t.id,lastNote.at);
    }
    for(const item of this.exchange.requests){
      const approval=item.owner===this.self&&item.status==='pending';
      if(approval||item.to===this.self&&['granted','declined','revoked'].includes(item.status))
        notify(item.id+'/'+item.status,'asset',approval?'等待素材审批':'素材申请有更新',item.query,item.task,new Date(item.updatedAt||item.created).toISOString());
    }
    for(const item of this.exchange.selections)if(item.owner===this.self)
      notify(item.id,'selection','收到选稿决定',item.reason,item.task,new Date(item.at).toISOString());
    const read=new Set(this.db.get('read',[]));
    const inbox=notices.sort((a,b)=>b.stamp.localeCompare(a.stamp)).map(n=>({...n,read:read.has(n.key)}));
    return {self:this.self,project:this.project,connected:this.connected,last:this.last,error:this.error,
      pairing:this.pairing,peers:this.peers,policy:this.policy,busy:this.active?.id||'',tasks:tasks.reverse(),
      exchange:this.exchange,inbox,metrics:summary(tasks,this.clock()),pending:this.outbox.length,
      conflicts:this.db.get('conflicts',[]).slice(-8)};
  }
  markRead(key) {
    const items=this.state().inbox.filter(n=>!key||key===n.key);
    this.db.set('read',[...new Set([...this.db.get('read',[]),...items.map(t=>t.key)])].slice(-1500));
    return {count:items.length};
  }
  request(op,params={}) {
    const transfer=op==='assets'||op==='detailImage'||params.files?.length;
    return this.wire.call('/api/team',{...params,op},{timeout:transfer?35000:9000});
  }
  async apply(packet) {
    if(packet.op==='plan'||packet.op==='note')return this.request(packet.op,packet);
    if(packet.spec?.images?.length)must(this.supportsDetailImages,'团队主机版本过低，请升级后再派发图片');
    const received=(await this.request('receipt',{command:packet})).ack;
    if(received)return received;
    const files=packet.spec?.images?.length?imagePayload(this.db,packet):undefined;
    return (await this.request('send',{command:packet,files})).ack;
  }
  async poll() {
    const packet=await this.request('sync');
    must(packet.self===this.self&&packet.device===this.device&&packet.project===this.project,'主机响应身份不匹配');
    this.source.leaseMs=packet.leaseMs;
    this.supportsDetailImages=packet.detailImages===true;
    this.peers=packet.peers;this.exchange=packet.exchange;
    this.cacheRows(packet.tasks);
    this.last=this.clock();
    this.pairing=false;
  }
  failed(e,retry) {
    const due=this.clock()+Math.min(30000,1000*2**Math.min(5,retry.attempts));
    this.db.set('backoff',{due,attempts:retry.attempts+1});
    this.error=e.code==='DENIED'?(this.pairing?'正在等待管理员核对配对码':'设备已撤销或未获授权，已停止接单'):
      /证书|身份不匹配/.test(e.message)?'主机身份校验未通过，请核对地址':retryHint;
    if(e.code==='DENIED'){
      this.exchange={requests:[],selections:[],audit:[]};
      if(!this.pairing)this.configure({enabled:false,autoAccept:false,autoReply:false});
    }
    this.halt();
  }
  async flush(force=false,target) {
    if(this.stopped)return;
    const retry=this.db.get('backoff',{due:0,attempts:0});
    if(!force&&this.clock()<retry.due)return;
    let answer,conflict;
    try{
      await this.poll();
      let changed=false;
      for(const row of this.outbox){
        if(!this.outbox.some(q=>q.eventId===row.eventId))continue;
        const cmd={...row};
        if(cmd.resolveDraft){
          const draft=this.outbox.find(q=>q.eventId===cmd.resolveDraft);
          const created=(await this.request('receipt',{command:this.packet(draft)})).ack;
          if(!created) {
            const local=this.withdraw(this.snapshot().find(t=>t.id===cmd.id),cmd);
            if(cmd.eventId===target)answer=local;
            continue;
          }
          const rest=this.outbox.filter(q=>![cmd.resolveDraft,cmd.eventId].includes(q.eventId));
          delete cmd.resolveDraft;cmd.version=created.version;cmd.offlineRevision=1;
          this.db.set('pending',[cmd,...rest]);
        }
        if(!cmd.tried)this.db.set('pending',this.outbox.map(c=>c.eventId===cmd.eventId?{...c,tried:true}:c));
        try{
          const result=await this.apply(this.packet(cmd));changed=true;
          if(cmd.eventId===target)answer=result;
        }catch(e){
          if(e.code!=='CONFLICT')throw e;
          this.rememberFailure(cmd,e.message);
          if(cmd.eventId===target)conflict=e;
        }
        this.db.set('pending',this.outbox.filter(q=>q.eventId!==cmd.eventId));
      }
      const journal=this.journal;
      if(journal?.command){
        try{
          const result=await this.apply(journal.command);changed=true;
          this.archive(result.type);
        }catch(e){
          if(e.code!=='CONFLICT')throw e;
          this.rememberFailure(journal.command,e.message);
          this.archive('obsolete');
        }
      }
      if(changed)await this.poll();
      if(this.error||retry.attempts)this.db.set('backoff',{due:0,attempts:0});
      this.error='';
    }catch(e){this.failed(e,retry);}
    if(conflict)throw conflict;
    return answer;
  }
  async sync(force=false) {return this.exclusive(()=>this.flush(force));}
  command(action,args={}) {
    return this.exclusive(async()=>{
      must(!this.pairing,'配对尚未完成');
      const draft=action==='cancel'&&this.outbox.some(c=>c.id===args.id&&c.action==='create');
      if(!draft && !this.error)await this.poll().catch(e=>this.failed(e,{attempts:0}));
      let pending;
      if(action==='plan'||action==='note'){
        must(this.connected,'拆分和留言需要团队在线');
        pending=action==='plan'?{op:'plan',eventId:randomUUID(),action,items:args.items,
          goal:sharedText(args.goal,120,'需求目标'),workflow:args.workflow||''}:
          {op:'note',eventId:randomUUID(),action,id:args.id,text:sharedText(args.text,1800,'任务留言'),replyTo:args.replyTo};
        this.db.set('pending',[...this.outbox,pending]);
      }else{
        if(action!=='create')must(Number.isSafeInteger(args.version)&&args.version>=0,'请核对操作所针对的任务版本');
        if(action==='approve')must(this.connected,'只能在线批准当前版本');
        if(action==='handoff'){
          must(this.connected,'交付前请先同步团队状态');
          args={...args,result:response(args.result)};
        }
        if(action==='create')args={...args,kind:args.kind||'document'};
        pending=['create','revise'].includes(action)?enqueueWithImages(this,action,args):this.enqueue(action,args);
      }
      if(!pending.eventId)return pending;
      return await this.flush(true,pending.eventId)||{id:pending.id,status:'pending',eventId:pending.eventId};
    });
  }
  async tick() {
    if(this.busy||this.stopped)return;
    this.busy=true;
    try{
      await this.sync();
      if(!this.ready||this.outbox.length||this.otherBusy())return;
      if(this.journal){
        const {grant,command}=this.journal;
        if(command)return;
        if(!(await this.request('renew',{grant})).renewed){this.archive('obsolete');return;}
        return await this.perform(grant,true);
      }
      const tasks=this.cache.filter(t=>t.status==='queued'&&t.kind==='code'&&!t.waitingFor.length&&
        assignee(t)===this.self&&this.approved(t)).sort(priority);
      if(!tasks.length)return;
      const eligible=[];
      for(const t of tasks){
        const reason=await this.check(t);
        if(reason)this.setGate(t,reason);
        else eligible.push(t);
      }
      if(!eligible.length||this.next>this.clock())return;
      const q=await Promise.resolve().then(()=>this.probe()).catch(()=>({auth:'chatgpt',available:false}));
      const gate=guardQuota(q,this.policy.minRemaining);
      if(gate){for(const t of eligible)this.setGate(t,gate);this.next=this.clock()+60000;return;}
      const grant=await this.exclusive(async()=>{
        await this.flush();
        if(!this.ready||this.outbox.length||this.otherBusy())return null;
        for(const t of eligible){
          if(!this.approved(t)||!this.cache.some(r=>r.id===t.id&&r.version===t.version))continue;
          const authority=this.policy.autoAccept&&this.policy.trusted?.includes(t.owner)?'auto':'manual';
          const {grant}=await this.request('claim',{job:{id:t.id,version:t.version},authority});
          if(!grant)continue;
          this.db.set('attempt',{grant});
          return grant;
        }
      });
      if(grant)return await this.perform(grant,false);
    }finally{this.busy=false;}
  }
  async perform(grant,restarting) {
    const controller=new AbortController(),{signal}=controller;
    this.active={id:grant.id,attemptId:grant.attemptId,controller};
    let renewing=false;
    const pulse=async()=>{
      if(renewing||signal.aborted)return;
      renewing=true;
      try{
        if(!this.ready||!(await this.request('renew',{grant})).renewed)controller.abort();
      }catch{controller.abort();}
      finally{renewing=false;}
    };
    const timer=setInterval(pulse,Math.max(50,Math.min(4000,Math.floor(this.source.leaseMs/3))));
    try{
      let result;
      try{
        await pulse();signal.throwIfAborted();
        const job=structuredClone(grant.job);
        must(job.assignedTo===this.self&&job.project===this.project&&job.kind==='code','任务身份校验未通过');
        const gate=await this.check(job);
        if(gate)result={verdict:'blocked',summary:gate};
        else if(restarting)result=await this.recover?.(job,signal,this.policy)??{verdict:'blocked',summary:'上次执行中断，需核对本机工作树及已交付版本。'};
        else result=await this.runner(job,signal,{...this.policy});
        signal.throwIfAborted();
      }catch(e){
        const fallback=signal.aborted?'执行已中断，保留本机现场。':'本机执行失败，请检查仓库、额度和权限。';
        result={verdict:'blocked',summary:!signal.aborted&&/^(?:已在本机生成提交 |Git |初始提交未确认|远端任务分支|工作树出现|检测到可能|项目规则)/.test(e.message)?e.message:fallback};
      }
      const {job,...proof}=grant;
      const command={action:'result',id:grant.id,version:grant.version,project:this.project,eventId:randomUUID(),
        grant:proof,result:publicResult(result)};
      this.db.set('attempt',{grant,command});
      if(!this.stopped)await this.sync(true);
    }finally{clearInterval(timer);this.active=null;}
  }
  async close() {
    this.stopped=true;this.halt();await this.queue;
    this.wire.close();
  }
}
