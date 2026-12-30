// The hub owns this SQLite file. Only the authenticated device context is
// allowed to choose a session. The isolated relay lab uses its own database.
import { randomUUID, createHash } from 'node:crypto';
import { line, members, opaque } from './store.mjs';
import {validateDetailImages} from './detail-image.mjs';

export const labProject = 'local.relay'; // "." is deliberately invalid for a Slack project.
export const stages = {build: 'worker', review: 'reviewer'};
export const assignee = t => t[stages[t.stage]];
export const terminal = t => ['passed', 'cancelled'].includes(t.status);
export const scenarios = ['signin', 'direct', 'clarify', 'reject', 'blocked'];
const fullRef = x => typeof x === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(x);
const validId = id => typeof id === 'string' && /^T-[A-F0-9]{12}$/.test(id);
const iso = ms => new Date(ms).toISOString();
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function requireState(ok, message) {
  if (!ok) throw Object.assign(new Error(message), {code:'CONFLICT'});
}
export function sharedText(value, length, label) {
  requireState(typeof value === 'string' && !!value.trim() && value.length <= length, label + '需要 1–' + length + ' 个字符');
  const clean = line(value, length, label);
  requireState(clean && clean === value.trim() && !/(?:-----BEGIN [\w ]*PRIVATE KEY|(?:password|token|secret|api[_-]?key)\s*[:=]\s*\S+|https?:\/\/[^/\s]+@|https?:\/\/hooks\.slack\.com\/)/i.test(clean), label + '可能包含敏感内容，已阻止记录');
  return clean;
}
export function spec(x) {
  const {worker,reviewer,dependencies = [],priority = 1,scenario = 'direct'} = x;
  requireState(members.includes(worker) && members.includes(reviewer) && worker !== reviewer, '执行者与验收者必须是两位不同的成员');
  requireState(Number.isInteger(priority) && priority >= 0 && priority <= 2, '优先级应为 0、1 或 2');
  requireState(scenarios.includes(scenario), '未知演练场景');
  requireState(Array.isArray(dependencies) && dependencies.length <= 24 && dependencies.every(validId) && new Set(dependencies).size === dependencies.length, '请指定最多 24 个不重复的前置任务');
  const extra={};
  if(x.kind!==undefined){
    requireState(['code','document','asset','build'].includes(x.kind),'请选择代码、文档、素材或构建');
    extra.kind=x.kind;
    if(x.workflow)requireState(/^[a-f0-9]{64}$/.test(x.workflow),'项目规则版本无效');
    extra.workflow=x.workflow||'';
    extra.group=x.group?sharedText(x.group,120,'所属需求'):'';
    extra.contextId=x.contextId?sharedText(x.contextId,128,'上下文'):'';
    extra.selection=x.selection?sharedText(x.selection,64,'选稿记录'):'';
  }
  // Keep the existing wire key and old receipt fingerprints. The legacy
  // simulator (no kind) keeps its original mandatory acceptance criteria.
  if(x.kind!==undefined && x.images!==undefined)extra.images=validateDetailImages(x.images);
  const empty=x.criteria===undefined||typeof x.criteria==='string'&&!x.criteria.trim();
  return {title:sharedText(x.title,240,'需求'), criteria:x.kind!==undefined&&empty?'':sharedText(x.criteria,1500,'详情描述'),
    worker,reviewer,priority,dependencies:[...dependencies],scenario,...extra};
}
function validateGraph(all, job) {
  const chain = [], visited = new Set();
  function walk(id) {
    const index = chain.indexOf(id);
    requireState(index === -1,'存在循环依赖 ' + [...chain.slice(index),id].join(' → '));
    if (visited.has(id)) return;
    const t = id === job.id ? job : all.get(id);
    requireState(t && t.status !== 'cancelled', '找不到有效的项目内前置任务 ' + id);
    chain.push(id);
    for (const dep of t.dependencies) walk(dep);
    chain.pop();
    visited.add(id);
  }
  walk(job.id);
}
function waiting(t, all) {
  return t.dependencies.filter(id => all.get(id)?.status !== 'passed');
}
function expose(t, all) {
  const {lease, ...view} = t;
  return {...view, waitingFor:waiting(t, all), assignedTo:assignee(t)};
}
function log(t, at, actor, type, text, fields = {}) {
  t.updatedAt = iso(at);
  t.version++;
  t.events.push({id:randomUUID(), at:t.updatedAt, from:actor, type, text, version:t.version,
    revision:t.revision, round:t.round, stage:t.stage, ...fields});
}
function finish(t, now, status) {
  if (!t.lease) return;
  const a = t.attempts.at(-1);
  a.finishedAt = iso(now);
  a.outcome = status;
  delete t.lease;
}
// An offline owner can stop work on the same revision even if a peer picked
// it up in the meantime. Never cross a new revision, a completed acceptance,
// a resume or another owner decision. Results always require exact equality.
function canStopOffline(t,cmd,self) {
  if (!t || self!==t.owner || !['cancel','pause'].includes(cmd.action) ||
      cmd.offlineRevision!==t.revision || terminal(t)) return false;
  const index=t.events.findIndex(e=>e.version===cmd.version && e.revision===t.revision);
  return index>=0 && t.events.slice(index+1).every(e=>
    ['claim','done','fail','invalid','blocked','expired','question','limit'].includes(e.type));
}
function reset(t, now, reason) {
  const paused = t.status === 'paused';
  finish(t,now,'superseded');
  Object.assign(t,{status:paused?'paused':'queued',saved:paused?'queued':'',stage:'build',reason,context:'',
    round:1,turns:0,base:'',ref:'',inputs:[],limit:false,needsCheck:false,savedReason:reason});
  t.revision++;
  t.revisions.push({revision:t.revision,at:iso(now),...spec(t),reason});
}
function rejectEvidence(t, now, reason) {
  finish(t,now,'invalid');
  t.status='blocked';
  t.reason=reason;
  t.needsCheck=true;
  log(t,now,assignee(t),'invalid',reason);
}
function report(t, now, result) {
  const actor = assignee(t);
  const {verdict,ref,base,checked,checks} = result || {};
  const summary = sharedText(result?.summary,720,'执行结论');
  if (verdict === 'question' || verdict === 'blocked') {
    finish(t,now,verdict);
    t.status = verdict;
    t.reason = verdict === 'question' ? sharedText(result.question || summary,360,'待答复问题') : summary;
    if (verdict === 'question') t.turns++;
    t.needsCheck = verdict === 'blocked';
    log(t,now,actor,verdict,t.reason);
    return;
  }
  requireState(fullRef(ref) && fullRef(base) && ref.length === base.length,'成果缺少完整的交付版本或基线');
  const evidence = sharedText(result.evidence,1500,'核验证据');
  const handoff=t.kind && t.kind!=='code';
  const proof={};
  if(handoff) {
    if(t.stage==='build'){
      const body=sharedText(result.body,8000,'交付正文');
      requireState(ref===deliveryRef(t,body,result) && base===deliveryBase(t),'交付摘要与正文或需求不一致');
      proof.body=body;
      if(t.kind==='asset')proof.material=result.material;
    }else{
      proof.expected=sharedText(result.expected,600,'预期');
      proof.observed=sharedText(result.observed,900,'实测');
      proof.method=t.kind==='build'?'现场运行记录':'成员独立核对';
    }
    if(t.kind==='build'){
      const run=result.run;
      requireState(run && Number.isSafeInteger(run.exitCode) && /^[a-f0-9]{64}$/.test(run.digest)
        && /^[a-f0-9]{64}$/.test(run.logHash),'构建必须有独立的本机运行记录');
      proof.run={digest:run.digest,logHash:run.logHash,exitCode:run.exitCode,
        environment:sharedText(run.environment,180,'环境'),steps:sharedText(run.steps,600,'复现步骤')};
      if(run.screenHash) {
        requireState(/^[a-f0-9]{64}$/.test(run.screenHash),'画面校验值无效');
        proof.run.screenHash=run.screenHash;
      }
      if(t.stage==='review'){
        const built=t.events.findLast(e=>e.type==='done'&&e.ref===t.ref);
        requireState(built?.run?.digest===run.digest,'验收构建与交付文件不一致');
        requireState(built.run.logHash!==run.logHash,'验收方需要独立的运行日志');
        requireState(verdict!=='pass'||proof.run.screenHash,'构建验收缺少截图或录屏校验值');
      }
      requireState(verdict==='fail'||run.exitCode===0,'运行失败的构建不能交付或通过');
    }
  }
  if (t.stage === 'build') {
    requireState(verdict === 'done','执行者不能自行验收');
    if(t.kind==='code'&&Array.isArray(checks)){
      requireState(checks.length<=50&&checks.every(q=>q&&/^[a-z0-9_.-]{1,48}$/i.test(q.name)&&Number.isSafeInteger(q.exitCode)),'执行命令记录无效');
      proof.checks=checks.map(({name,exitCode})=>({name,exitCode}));
    }
    requireState(!t.base || (base === t.base && ref !== t.ref), '返工必须交付同一基线上的新版本');
    finish(t,now,verdict);
    t.base=base;
    t.ref=ref;
    log(t,now,actor,'done',summary,{base,ref,evidence,inputs:t.inputs,...proof});
    t.stage='review';
    t.status='queued';
    t.context=summary+'\n'+evidence;
    t.reason='';
    return;
  }
  requireState(actor !== t.worker && ['fail','pass'].includes(verdict), '只能由指定验收者提交结论');
  requireState(t.ref === ref && t.base === base,'验收版本与当前交付不一致');
  if(!handoff)requireState(Array.isArray(checks) && checks.length && checks.length <= 50 &&
    checks.every(q=>q && typeof q.name === 'string' && /^[a-z0-9_.-]{1,48}$/i.test(q.name) && Number.isSafeInteger(q.exitCode)), '缺少独立命令及退出码');
  requireState(verdict !== 'pass' || (checked === true && (handoff || checks.every(q=>q.exitCode === 0))), '检查未成功或未完成，不能通过');
  finish(t,now,verdict);
  log(t,now,actor,verdict,summary,{base,ref,evidence,checks:handoff?[]:checks.map(({name,exitCode})=>({name,exitCode})),...proof});
  if (verdict === 'pass') {
    t.status='passed';
    t.reason='';
  } else if (t.round >= 4) {
    t.status='question';
    t.limit=true;
    t.reason='已完成三次自动返工，仍未通过。请修订需求或取消任务。';
    log(t,now,actor,'limit',t.reason);
  } else {
    t.round++;
    t.turns=0;
    t.stage='build';
    t.status='queued';
    t.reason='等待修复上一轮未通过项';
    t.context=summary+'\n'+evidence;
  }
}

export const deliveryBase=t=>digest([t.project,t.id,t.revision,t.criteria,t.inputs,...(t.images||[]).map(i=>i.digest)]);
export const deliveryRef=(t,body,result={})=>digest([deliveryBase(t),t.kind==='build'?result.run?.digest:
  t.kind==='asset'?result.material?.items.map(i=>i.digest).sort():body]);
// All writes, including the receipt and invalidation of dependents, commit together.
// Version is the optimistic concurrency key. Revision identifies the business input.
export class LocalBoard {
  constructor(store,{project=labProject, clock=Date.now, leaseMs=30000}={}) {
    requireState(typeof project === 'string' && /^[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+$/.test(project), '共享项目需要独立命名空间');
    requireState(Number.isSafeInteger(leaseMs) && leaseMs >= 60,'领取有效期无效');
    this.store=store;
    this.db=store.db;
    this.clock=clock;
    this.leaseMs=leaseMs;
    this.project=project;
    this.db.exec(`CREATE TABLE IF NOT EXISTS shared_tasks(
      project TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(project,id));
      CREATE TABLE IF NOT EXISTS shared_receipts(
      project TEXT NOT NULL, actor TEXT NOT NULL, event TEXT NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(project,actor,event));`);
  }
  load() {
    return new Map(this.db.prepare('SELECT id,body FROM shared_tasks WHERE project=? ORDER BY rowid').all(this.project)
      .map(row => [row.id,JSON.parse(row.body)]));
  }
  write(t, previous) {
    const body = JSON.stringify(t);
    if (!previous) this.db.prepare('INSERT INTO shared_tasks VALUES(?,?,?,?)').run(this.project,t.id,t.version,body);
    else requireState(this.db.prepare('UPDATE shared_tasks SET version=?,body=? WHERE project=? AND id=? AND version=?')
      .run(t.version,body,this.project,t.id,previous).changes === 1,'任务已变更，请刷新后重试');
  }
  sweep() {
    this.store.tx(()=>{
      const now=this.clock();
      for (const {body} of this.db.prepare("SELECT body FROM shared_tasks WHERE project=? AND json_extract(body,'$.lease.until')<=?").all(this.project,now)) {
        const t=JSON.parse(body), before=t.version;
        finish(t,now,'expired');
        t.status='blocked';
        t.needsCheck=true;
        t.reason='执行权已过期。请核对原设备、工作树与交付回执，再决定是否重试。';
        log(t,now,assignee(t),'expired',t.reason);
        this.write(t,before);
      }
    });
  }
  list() {
    this.sweep();
    const all=this.load();
    return [...all.values()].map(t=>expose(t,all));
  }
  session(self,device) {
    requireState(members.includes(self) && typeof device === 'string' && /^[\w-]{1,64}$/.test(device),'成员或设备无效');
    return Object.freeze({kind:'shared',project:this.project,self,device,leaseMs:this.leaseMs,
      list:()=>this.list(), claim:(job,authorization)=>this.claim(self,device,job,authorization),
      renew:grant=>this.renew(self,device,grant), send:cmd=>this.apply(self,device,cmd),
      receipt:cmd=>this.receipt(self,device,cmd)});
  }
  receipt(self,device,cmd) {
    const record = this.db.prepare('SELECT digest,body FROM shared_receipts WHERE project=? AND actor=? AND event=?')
      .get(this.project,self,cmd.eventId);
    if (!record) return null;
    requireState(record.digest===digest([device,cmd]),'同一事件不能更换设备或内容');
    return JSON.parse(record.body);
  }
  claim(self,device,job,authorization='test') {
    requireState(['test','manual','owner','auto'].includes(authorization),'本机授权记录无效');
    this.sweep();
    return this.store.tx(()=>{
      const now=this.clock(), all=this.load(), t=all.get(job.id);
      if (!t || t.version!==job.version || t.status!=='queued' || t.project!==job.project ||
        assignee(t)!==self || waiting(t,all).length || [...all.values()].some(x=>x.lease?.device===device)) return null;
      const attemptId=randomUUID(), secret=opaque(), until=now+this.leaseMs;
      t.inputs=t.dependencies.map(id=>({id,revision:all.get(id).revision,ref:all.get(id).ref}));
      t.lease={attemptId,secret,device,until};
      t.attempts.push({id:attemptId,member:self,device,stage:t.stage,round:t.round,revision:t.revision,authorization,
        startedAt:iso(now),expiresAt:iso(until),outcome:'active'});
      t.status=t.stage==='build'?'working':'reviewing';
      t.reason='';
      log(t,now,self,'claim',t.stage==='build'?'领取执行任务':'领取独立验收任务',{attemptId,device,authorization});
      this.write(t,job.version);
      return {id:t.id,project:this.project,attemptId,version:t.version,secret,job:expose(t,all)};
    });
  }
  valid(t,self,device,grant,now) {
    return Boolean(t?.lease && assignee(t)===self && t.lease.device===device && grant?.secret===t.lease.secret &&
      grant.attemptId===t.lease.attemptId && t.version===grant.version && grant.id===t.id &&
      grant.project===this.project && t.lease.until>now);
  }
  renew(self,device,grant) {
    return this.store.tx(()=>{
      const now=this.clock(), t=this.load().get(grant?.id);
      if (!this.valid(t,self,device,grant,now)) return false;
      t.lease.until=now+this.leaseMs;
      t.attempts.at(-1).expiresAt=iso(t.lease.until);
      this.write(t,t.version);
      return true;
    });
  }
  apply(self,device,cmd) {
    requireState(cmd && cmd.project===this.project && validId(cmd.id) &&
      typeof cmd.eventId==='string' && /^[0-9a-f-]{36}$/.test(cmd.eventId),'无效项目、任务或事件');
    this.sweep();
    return this.store.tx(()=>{
      const prior=this.receipt(self,device,cmd);
      if (prior) return prior;
      const all=this.load(), now=this.clock(), {id,action,version}=cmd;
      let t=all.get(id);
      const before=t?.version||0;
      if (action==='create') {
        requireState(!t && version===0,'编号已存在');
        t={...spec(cmd.spec),id,project:this.project,owner:self,createdAt:iso(now),version:0,revision:0,events:[],attempts:[],revisions:[]};
        validateGraph(all,t);
        reset(t,now,'');
        log(t,now,self,'create',t.title,{evidence:t.criteria});
      } else {
        requireState(t && (t.version===version || canStopOffline(t,cmd,self)),'任务已变更，旧操作未生效');
        if(action==='handoff'){
          requireState(t.kind && t.kind!=='code' && assignee(t)===self,'请由指定成员提交，代码任务仅可通过独立工作树交付');
          const grant=this.claim(self,device,t,'manual');
          requireState(grant,'任务尚未就绪或正在由其他设备处理');
          t=this.load().get(id);
          const result={...cmd.result};
          if(t.kind==='asset'&&['done','pass','fail'].includes(result.verdict)){
            requireState(this.assetReceipt,'需要在已授权的素材库核对原图');
            result.material=this.assetReceipt(t,result);
          }
          if(t.stage==='build' && result.verdict==='done') {
            result.base=deliveryBase(t);
            result.ref=deliveryRef(t,sharedText(result.body,8000,'交付正文'),result);
          }
          if(t.stage==='review')result.base=t.base;
          report(t,now,result);
        } else if (action==='result') {
          requireState(!t.kind||t.kind==='code','请使用指定的交付方式');
          requireState(this.valid(t,self,device,cmd.grant,now),'执行权已失效或不属于本机');
          try { report(t,now,cmd.result); }
          catch (e) {
            if (e.code!=='CONFLICT') throw e;
            rejectEvidence(t,now,e.message);
          }
        } else if (action==='retry') {
          requireState(assignee(t)===self && t.status==='blocked' && cmd.confirmed===true,'需要当前执行端核对现场后重试');
          t.status='queued';t.reason='';t.needsCheck=false;
          log(t,now,self,'retry','已核对现场，允许重新领取');
        } else {
          requireState(self===t.owner,'仅发起人可以控制任务');
          requireState(t.status!=='cancelled' && (action==='revise'||t.status!=='passed'),'任务已结束');
          if (action==='revise') {
            const next=spec({...spec(t),...cmd.spec});
            requireState(JSON.stringify(next)!==JSON.stringify(spec(t)),'修订内容未发生变化');
            Object.assign(t,next);
            validateGraph(all,t);
            reset(t,now,'需求已修订，旧证据仅供回查');
            log(t,now,self,'revise',t.reason,{evidence:t.criteria});
            this.invalidate(all,t,now);
          } else if (action==='pause'||action==='cancel') {
            requireState(action!=='pause'||t.status!=='paused','任务已暂停');
            if (action==='pause') {
              t.saved=t.lease?'blocked':t.status;
              t.needsCheck=!!t.lease||!!t.needsCheck;
              t.savedReason=t.lease?'运行时被暂停，请核对现场后重试':t.reason;
            }
            finish(t,now,action);
            t.status=action==='pause'?'paused':'cancelled';
            t.reason=action==='pause'?'发起人已暂停任务':'已取消，已有成果和历史记录保留';
            log(t,now,self,action,t.reason);
          } else if (action==='resume') {
            requireState(t.status==='paused','此任务未暂停');
            t.status=t.saved;
            t.reason=t.savedReason||'';
            log(t,now,self,'resume','恢复任务'+(t.needsCheck?'，等待原执行端核对现场':''));
          } else if (action==='reply') {
            requireState(t.status==='question' && !t.limit,'当前任务需要修订或没有待答复问题');
            const answer=sharedText(cmd.text,600,'答复');
            t.status='queued';
            t.context=(t.context+'\n疑问：'+t.reason+'\n答复：'+answer).slice(-3000);
            t.reason='';
            if(cmd.rule)requireState(t.workflow&&cmd.rule===t.workflow&&t.turns<=2,'已超过自动澄清次数或规则版本不一致');
            log(t,now,self,'reply',answer,cmd.rule?{rule:cmd.rule}:{});
          } else requireState(false,'未知任务操作');
        }
      }
      this.write(t,action==='handoff'?before+1:before);
      const ack={id,version:t.version,eventId:cmd.eventId,status:t.status,type:t.events.at(-1).type};
      this.db.prepare('INSERT INTO shared_receipts VALUES(?,?,?,?,?)').run(this.project,self,cmd.eventId,digest([device,cmd]),JSON.stringify(ack));
      return ack;
    });
  }
  invalidate(all,root,now) {
    const affected=new Set([root.id]);
    for (const id of affected) {
      for (const t of all.values()) {
        if (affected.has(t.id)||!t.dependencies.includes(id)||t.status==='cancelled') continue;
        affected.add(t.id);
        const before=t.version;
        reset(t,now,'前置任务 '+root.id+' 已修订，需重新核验');
        log(t,now,root.owner,'invalidate',t.reason);
        this.write(t,before);
      }
    }
  }
}
