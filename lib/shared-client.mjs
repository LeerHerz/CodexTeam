import { randomUUID } from 'node:crypto';
import { taskId } from './engine.mjs';
import { assignee, requireState, sharedText, spec, terminal } from './board.mjs';

const keyFor = t => t.id+':'+t.version;
const ordered = (a,b) => b.priority-a.priority || a.createdAt.localeCompare(b.createdAt);
const running = t => t?.status==='working'||t?.status==='reviewing';
const offline = '等待本机重新连接';
export function guardQuota(q,min) {
  if (q?.auth!=='chatgpt') return '需要本人使用 ChatGPT 登录';
  if (!q.available || !Number.isFinite(q.remaining) || q.remaining<0 || q.remaining>100) return '未能确认可用额度';
  if (!Number.isInteger(min) || min<10 || min>90 || q.remaining<=min) return '剩余额度已达到保留线';
  return '';
}
export function publicResult(r) {
  // A local runner may return a path, logs or metadata. Allow-list only evidence.
  try {
    const {verdict,ref,base,checked} = r;
    requireState(['done','fail','pass','question','blocked'].includes(verdict),'执行结论无效');
    const result={verdict,summary:sharedText(r.summary,720,'执行结论')};
    if (r.question) result.question=sharedText(r.question,360,'待答复问题');
    if (r.evidence) result.evidence=sharedText(r.evidence,1500,'核验证据');
    for (const [k,v] of Object.entries({ref,base})) if (typeof v==='string' && /^[a-f0-9]{40,64}$/.test(v)) result[k]=v;
    if (checked===true) result.checked=true;
    if (Array.isArray(r.checks) && r.checks.length<=50) result.checks=r.checks.map(q=>({
      name:/^[\w.-]{1,48}$/.test(q.name)?q.name:'command', exitCode:Number.isSafeInteger(q.exitCode)?q.exitCode:null
    }));
    return result;
  } catch {
    return {verdict:'blocked',summary:'结果无效或含敏感内容，已保留本机现场，请人工核对。'};
  }
}

// Transport operations are synchronous for the local test source. The runner is
// asynchronous. Its only authority is the policy and approval in THIS device DB.
export class SharedClient {
  constructor(store, source, {runner,probe,recover,clock=Date.now,policy={},online=true}={}) {
    requireState(source?.kind==='shared' && typeof runner==='function' && typeof probe==='function','缺少共享来源、本机执行器或额度检查');
    this.db=store;
    this.source=source;
    this.self=source.self;
    this.device=source.device;
    this.project=source.project;
    this.clock=clock;
    this.runner=runner;
    this.probe=probe;
    this.recover=recover;
    this.busy=false;
    this.online=online;
    this.active=null;
    this.error=store.get('backoff')?.due>clock()?'共享后台等待重试':'';
    const scope=[this.project,this.self,this.device].join('/');
    requireState(store.get('scope',scope)===scope,'当前客户端目录已绑定其他项目、主人或设备');
    store.set('scope',scope);
    this.policy={enabled:false,autoAccept:false,paused:false,minRemaining:10,allowWrite:false,autoPush:false,
      ...store.get('policy',policy)};
    this.configure(this.policy);
  }
  configure(changes) {
    const p={...this.policy,...changes};
    requireState(['enabled','autoAccept','paused','allowWrite','autoPush'].every(k=>typeof p[k]==='boolean') &&
      Number.isInteger(p.minRemaining) && p.minRemaining>=10 && p.minRemaining<=90 &&
      (!p.autoPush||p.allowWrite),'本机权限或额度保留线无效');
    if (p.paused||!p.enabled||this.policy.allowWrite&&!p.allowWrite||this.policy.autoPush&&!p.autoPush ||
        this.policy.autoAccept&&!p.autoAccept) this.halt();
    if (!p.enabled) this.db.set('approvals',{});
    this.policy=p;
    this.db.set('policy',p);
  }
  setOnline(value) {
    this.online=!!value;
    if (!this.online) this.halt();
    else this.sync(true);
  }
  halt() { this.active?.controller.abort(); }
  get cache() { return this.db.get('cache',[]); }
  get outbox() { return this.db.get('pending',[]); }
  get journal() { return this.db.get('attempt'); }
  get ready() { return this.online && this.policy.enabled && !this.policy.paused && !this.error; }
  approved(t) {
    return this.policy.autoAccept || t.owner===this.self || !!this.db.get('approvals',{})[keyFor(t)];
  }
  snapshot() {
    const gates=this.db.get('gates',{}), commands=this.outbox;
    const rows=this.cache.map(t=>{
      const local=assignee(t)===this.self;
      const eligible=local && t.status==='queued' && !t.waitingFor.length;
      const cmd=commands.find(c=>c.id===t.id);
      const approval=eligible && !this.approved(t);
      const gate=eligible && !approval && gates[keyFor(t)];
      return {...t,local,approval,gate:gate||'',pending:cmd?.action||'',
        canReply:t.status==='question' && t.owner===this.self && !t.limit,
        canRetry:t.status==='blocked' && local};
    });
    const drafts=commands.filter(c=>c.action==='create' && !rows.some(t=>t.id===c.id)).map(c=>({...c.spec,id:c.id,project:this.project,
      version:0,revision:1,stage:'build',round:1,status:'draft',owner:this.self,createdAt:c.at,
      updatedAt:c.at,events:[],waitingFor:[],attempts:[],pending:'create',reason:'等待提交到共享后台'}));
    return [...rows,...drafts,...this.db.get('withdrawn',[])];
  }
  inbox() {
    const jobs=this.snapshot();
    return {
      approvals:jobs.filter(t=>t.approval).map(t=>t.id),
      decisions:jobs.filter(t=>t.owner===this.self && t.status==='question').map(t=>t.id),
      blocked:jobs.filter(t=>t.gate||t.canRetry).map(t=>t.id),
      accepted:jobs.filter(t=>t.status==='passed'&&t.owner===this.self).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,5).map(t=>t.id)
    };
  }
  // Store intent BEFORE sending it. A withdrawn local draft has never been
  // published. A command with an ambiguous acknowledgement must be reconciled.
  withdraw(t,cmd) {
    this.db.tx(()=>{
      this.db.set('pending',this.outbox.filter(c=>c.id!==t.id));
      this.db.set('withdrawn',[...this.db.get('withdrawn',[]),{...t,status:'cancelled',pending:'',
        updatedAt:cmd.at,reason:'已在本机撤回，未派发',events:[{type:'cancel',from:this.self,at:cmd.at,text:'本机已撤回待发任务'}]}]);
    });
    return {id:t.id,status:'cancelled',localOnly:true};
  }
  command(action,args={}) {
    if (this.online && !(action==='cancel' && this.outbox.some(q=>q.id===args.id && q.action==='create'))) this.sync();
    const queued=this.enqueue(action,args);
    if(!queued.eventId)return queued;
    return this.sync(true,queued.eventId)||{id:queued.id,status:'pending'};
  }
  enqueue(action,args={}) {
    requireState(['create','pause','cancel','resume','reply','retry','approve','revise','handoff'].includes(action),'未知操作');
    const id=action==='create'?taskId():args.id;
    const t=this.snapshot().find(x=>x.id===id);
    const cmd={id,action,version:t?.version||0,project:this.project,eventId:randomUUID(),at:new Date(this.clock()).toISOString()};
    if (action==='create') cmd.spec=spec(args);
    else {
      requireState(t && (args.version===undefined || t.version===args.version),'任务已变更，请刷新后重试');
      requireState(!terminal(t)||action==='revise'&&t.status==='passed','任务已结束');
      if (action==='approve') {
        requireState(t.approval && this.policy.enabled && !t.pending,'此任务不在本机等待批准');
        this.db.set('approvals',{...this.db.get('approvals',{}),[keyFor(t)]:true});
        return {id,status:'approved'};
      }
      if(action==='handoff'){
        requireState(t.local && t.kind && t.kind!=='code' && t.status==='queued' && !t.waitingFor.length,'请核对本机身份、任务阶段和前置任务');
        cmd.result=args.result;
      }else if (action==='retry') {
        requireState(t.canRetry && args.confirmed===true,'请由原执行端先核对工作树和回执');
        cmd.confirmed=true;
      } else requireState(t.owner===this.self,'仅发起人可以控制任务');
      if (action==='reply') {
        requireState(t.canReply,'当前没有待答复的问题');
        cmd.text=sharedText(args.text,600,'答复');
      }
      if (action==='revise') cmd.spec=spec({...spec(t),...args});
      if ((!this.online||this.error) && ['pause','cancel'].includes(action)) cmd.offlineRevision=t.revision;
      if (action==='cancel' && t.pending==='create') {
        const draft=this.outbox.find(c=>c.id===id);
        if (!draft.tried) return this.withdraw(t,cmd);
        // The create may have reached the backend. Resolve before retrying it.
        cmd.resolveDraft=draft.eventId;
      } else requireState(!t.pending,'已有操作等待同步');
      if (['pause','cancel','revise'].includes(action)&&this.active?.id===id) this.halt();
    }
    const queue=this.outbox;
    if (cmd.resolveDraft) queue.unshift(cmd); else queue.push(cmd);
    this.db.set('pending',queue);
    return cmd;
  }
  rememberFailure(cmd,message) {
    this.db.set('conflicts',[...this.db.get('conflicts',[]),{id:cmd.id,action:cmd.action,message,at:new Date(this.clock()).toISOString()}].slice(-30));
  }
  sync(force=false, target) {
    if (!this.online) { this.error=offline; return; }
    const retry=this.db.get('backoff',{due:0,attempts:0});
    if (!force && this.clock()<retry.due) return;
    let answer, conflict;
    try {
      // Read cancellation/revision and acknowledge in-flight sends before work.
      this.cacheRows(this.source.list());
      for (const original of this.outbox) {
        const cmd={...original};
        if (!this.outbox.some(q=>q.eventId===cmd.eventId)) continue;
        if (cmd.resolveDraft) {
          const draft=this.outbox.find(c=>c.eventId===cmd.resolveDraft);
          const created=this.source.receipt(this.packet(draft));
          const rest=this.outbox.filter(c=>c.eventId!==cmd.resolveDraft && c.eventId!==cmd.eventId);
          if (!created) {
            const local=this.withdraw(this.snapshot().find(t=>t.id===cmd.id),cmd);
            if (cmd.eventId===target) answer=local;
            continue;
          }
          delete cmd.resolveDraft;
          cmd.version=created.version;
          cmd.offlineRevision=1;
          this.db.set('pending',[cmd,...rest]);
        }
        const packet=this.packet(cmd);
        if (!cmd.tried) this.db.set('pending',this.outbox.map(c=>c.eventId===cmd.eventId?{...c,tried:true}:c));
        try {
          const ack=this.source.receipt(packet)||this.source.send(packet);
          if (cmd.eventId===target) answer=ack;
        } catch(e) {
          if (e.code!=='CONFLICT') throw e;
          this.rememberFailure(cmd,e.message);
          if (cmd.eventId===target) conflict=e;
        }
        this.db.set('pending',this.outbox.filter(c=>c.eventId!==cmd.eventId));
      }
      if (this.journal?.command) this.deliver();
      if (this.error||retry.attempts) this.db.set('backoff',{due:0,attempts:0});
      this.error='';
      this.cacheRows(this.source.list());
    } catch {
      const ms=Math.min(60000,1000*2**Math.min(6,retry.attempts));
      this.db.set('backoff',{due:this.clock()+ms,attempts:retry.attempts+1});
      this.error='共享后台暂时不可用，记录已保留，将自动重试';
      this.halt();
    }
    if (conflict) throw conflict;
    return answer;
  }
  packet(cmd) { const {tried, ...packet}=cmd; return packet; }
  cacheRows(rows) {
    if (this.active && !rows.some(t=>t.id===this.active.id && running(t) && t.attempts.at(-1)?.id===this.active.attemptId))
      this.halt();
    if (JSON.stringify(this.cache)!==JSON.stringify(rows)) {
      this.db.set('cache',rows);
      const keys=new Set(rows.filter(t=>t.status==='queued').map(keyFor));
      for (const name of ['approvals','gates'])
        this.db.set(name,Object.fromEntries(Object.entries(this.db.get(name,{})).filter(([key])=>keys.has(key))));
    }
  }
  archive(outcome) {
    const j=this.journal;
    if (!j) return;
    const {id,attemptId}=j.grant;
    this.db.tx(()=>{
      this.db.set('history:'+attemptId,{id,attemptId,outcome,ref:j.command?.result.ref||'',at:new Date(this.clock()).toISOString()});
      this.db.set('attempt',null);
    });
  }
  deliver() {
    const {command}=this.journal;
    try {
      // A server-side commit may already exist even if no ACK reached this device.
      const ack=this.source.receipt(command)||this.source.send(command);
      this.archive(ack.type);
    } catch(e) {
      if (e.code!=='CONFLICT') throw e;
      this.rememberFailure(command,e.message);
      this.archive('obsolete');
    }
  }
  setGate(t,reason) {
    const gates=this.db.get('gates',{});
    if (gates[keyFor(t)]===reason) return;
    gates[keyFor(t)]=reason;
    this.db.set('gates',gates);
  }
  async tick({only}={}) {
    if (this.busy) return false;
    this.busy=true;
    try {
      this.sync();
      if (!this.ready || this.outbox.length) return false;
      const interrupted=this.journal;
      if (interrupted) {
        if (interrupted.command || (only && interrupted.grant.id!==only)) return false;
        const {grant}=interrupted;
        if (!this.source.renew(grant)) {this.archive('obsolete');this.sync();return false;}
        return await this.execute(grant,true);
      }
      const ready=this.cache.filter(t=>t.status==='queued' && !t.waitingFor.length &&
        assignee(t)===this.self && this.approved(t) && (!only||t.id===only)).sort(ordered);
      if (!ready.length) return false;
      const q=await Promise.resolve().then(()=>this.probe()).catch(()=>({auth:'chatgpt',available:false}));
      const gate=guardQuota(q,this.policy.minRemaining);
      if (gate) {for (const t of ready) this.setGate(t,gate);return false;}
      this.sync();
      if (!this.ready || this.outbox.length) return false;
      for (const t of ready) {
        if (!this.approved(t)) continue;
        const authority=t.owner===this.self?'owner':this.policy.autoAccept?'auto':'manual';
        const grant=this.source.claim(t,authority);
        if (!grant) continue;
        this.db.set('attempt',{grant});
        return await this.execute(grant,false);
      }
      return false;
    } finally { this.busy=false; }
  }
  async execute(grant,restarting) {
    const controller=new AbortController();
    const {signal}=controller;
    this.active={id:grant.id,attemptId:grant.attemptId,controller};
    const pulse=()=>{
      try {
        if (!this.online || !this.policy.enabled || this.policy.paused || !this.source.renew(grant)) controller.abort();
      } catch { controller.abort(); }
    };
    const timer=setInterval(pulse,Math.max(15,Math.floor(this.source.leaseMs/3)));
    try {
      let result;
      try {
        pulse();
        signal.throwIfAborted();
        const job=structuredClone(grant.job);
        const policy={...this.policy};
        if (restarting) result=await this.recover?.(job,signal,policy) ?? {
          verdict:'blocked',summary:'上次执行中断，未能确认已有成果，请核对工作树与交付回执。'};
        else result=await this.runner(job,signal,policy);
        signal.throwIfAborted();
      } catch {
        result={verdict:'blocked',summary:signal.aborted?'执行已中断，保留现场，请核对后重试。':'本机执行失败，已保留现场，请检查后再重试。'};
      }
      const {job,...proof}=grant;
      const command={action:'result',id:grant.id,version:grant.version,project:this.project,
        eventId:randomUUID(),grant:proof,result:publicResult(result)};
      this.db.set('attempt',{grant,command});
      this.sync(true);
      return true;
    } finally {clearInterval(timer);this.active=null;}
  }
}
