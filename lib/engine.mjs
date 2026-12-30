import { randomUUID, randomBytes } from 'node:crypto';
import { line, members, sanitize } from './store.mjs';

export const stamp=()=>new Date().toISOString();
const terminal=t=>['cancelled','passed'].includes(t.status);
const check=(x,msg='无效的任务消息')=>{if(!x)throw Error(msg)};
const short=(s,n)=>sanitize(s).slice(0,n).trim();
const refOK=s=>typeof s==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})?$/.test(s);
export const taskId=()=>'T-'+randomBytes(6).toString('hex').toUpperCase();
function event(t,from,to,type,text,evidence=''){
  t.updatedAt=stamp();
  t.events.push({at:t.updatedAt,from,to,type,text:short(text,2200),evidence:short(evidence,1500)});
}
function memberOf(t,stage){
  return stage==='build'?t.worker:stage==='review'?t.reviewer:t.owner;
}
function validateSpec(t){
  check([t.owner,t.worker,t.reviewer].every(m=>members.includes(m))&&t.worker!==t.reviewer,'执行者与验收者必须是两位不同的成员');
  t.title=line(t.title,240,'需求');t.criteria=line(t.criteria,1500,'验收标准');
}
export function view(t,self){
  const {id,title,criteria,owner,worker,reviewer,status,round,demo,createdAt,updatedAt,events,ref,stage,base,project}=t;
  return {id,title,criteria,owner,worker,reviewer,status,round,demo,createdAt,updatedAt,events,ref,stage,base,project,
    canAct:!demo&&!!t.job&&['approval','blocked'].includes(status),canReply:!demo&&owner===self&&status==='question'};
}

export class Engine{
  constructor(store,config,runner,{notify=()=>{},demo=false}={}){
    this.db=store;this.c=config;this.runner=runner;this.notify=notify;this.demo=demo;
    this.active=null;
    for(const t of store.all())if(t.running){
      t.running=false;t.status='blocked';
      event(t,config.self,config.self,'blocked','运行时中断，请先检查本地工作树和远端分支，再手动重试。');
      store.tx(()=>{
        store.save(t);
        this.progress(t,'blocked','对方执行中断，等待其主人核对工作树。');
      });
    }
  }
  dispatch(t,type,to,payload){
    const e={id:randomUUID(),taskId:t.id,at:stamp(),type,from:this.c.self,to,payload:{...payload,project:t.project,seq:t.seq}};
    this.db.enqueue(e);
  }
  create(input){
    check(this.c.live&&!this.c.paused,'请先连接团队并恢复本机接单');
    const t={id:taskId(),project:this.c.project,title:input.title,criteria:input.criteria,owner:this.c.self,
      worker:input.worker,reviewer:input.reviewer,status:'queued',round:1,seq:0,turns:0,stage:'build',
      ref:'',base:'',context:'',demo:this.demo,createdAt:stamp(),events:[],job:false,running:false};
    validateSpec(t);
    this.db.tx(()=>{
      event(t,t.owner,t.worker,'create',t.title,t.criteria);
      this.assign(t,'build','按照原始需求执行，提交可核对的成果。');
      this.db.save(t);
    });
    return t.id;
  }
  assign(t,stage,context){
    t.stage=stage;t.seq++;t.context=short(context,3200);t.status='queued';
    t.running=false;t.job=false;
    const recipient=memberOf(t,stage);
    event(t,t.owner,recipient,'assign',({build:'委派执行',review:'请求独立验收',clarify:'核对已有需求'})[stage]+' · 第 '+t.round+' 轮\n'+t.context);
    if(recipient===this.c.self){t.job=true;return}
    const {title,criteria,owner,worker,reviewer,round,ref,base}=t;
    this.dispatch(t,'assign',recipient,{title,criteria,owner,worker,reviewer,round,stage,context:t.context,ref,base});
  }
  broadcast(t,status,text,evidence=''){
    // A worker's delivery and the owner's transition share an epoch. A newer
    // assignment always supersedes late progress messages from an older one.
    for(const to of new Set([t.worker,t.reviewer]))if(to!==this.c.self)
      this.dispatch(t,'state',to,{status,text:short(text,950),evidence:short(evidence,980),ref:t.ref,round:t.round});
  }
  receive(e){
    if(!e||!members.includes(e.from)||e.from===this.c.self||e.to!==this.c.self||
       !/^T-[A-F0-9]{12}$/.test(e.taskId)||!/^[a-f0-9-]{36}$/.test(e.id)||
       !e.payload||e.payload.project!==this.c.project||!Number.isSafeInteger(e.payload.seq)||e.payload.seq<1)return false;
    return this.db.tx(()=>{
      if(!this.db.firstSeen(e.from+':'+e.id))return false;
      const p=e.payload, me=this.c.self;
      let t=this.db.task(e.taskId);
      const markerKey='seenState:'+p.project+':'+e.from+':'+e.taskId;
      if(!t&&e.type==='state'){
        const old=this.db.get(markerKey,{seq:0});
        if(['cancelled','passed','paused','blocked','question','reviewing','working'].includes(p.status)&&
           p.seq>=old.seq&&!terminal(old))this.db.set(markerKey,{seq:p.seq,status:p.status});
        return false;
      }
      if(t&&(terminal(t)||t.demo!==this.demo||t.project!==this.c.project))return false;
      if(e.type==='assign'){
        const marker=this.db.get(markerKey,{seq:0});
        if(terminal(marker)||marker.seq>=p.seq)return false;
        if(!['build','review'].includes(p.stage)||p.owner!==e.from||memberOf(p,p.stage)!==me||
          !Number.isInteger(p.round)||p.round<1||p.round>4||!refOK(p.ref)||!refOK(p.base)||
          typeof p.context!=='string'||p.context.length>3200)return false;
        const spec={owner:p.owner,worker:p.worker,reviewer:p.reviewer,title:p.title,criteria:p.criteria};
        try{validateSpec(spec)}catch{return false}
        if(t&&(p.seq<=t.seq||Object.keys(spec).some(k=>t[k]!==spec[k])))return false;
        if(!t)t={...spec,id:e.taskId,project:p.project,demo:this.demo,createdAt:stamp(),events:[]};
        this.abort(t);
        Object.assign(t,{round:p.round,seq:p.seq,stage:p.stage,ref:p.ref,base:p.base,context:short(p.context,3200),
          status:this.c.autoAccept?'queued':'approval',running:false,job:true});
        event(t,e.from,me,'assign',(p.stage==='build'?'请求执行':'请求独立验收')+' · '+t.context);
        if(t.status==='approval'){this.progress(t,'approval','等待本机主人批准');this.notify(t)}
      }else if(!t)return false;
      else if(e.type==='state'){
        if(e.from!==t.owner||p.seq<t.seq||!['cancelled','passed','paused','blocked','question','reviewing','working'].includes(p.status))return false;
        if(!refOK(p.ref)||typeof p.text!=='string')return false;
        this.abort(t);
        t.seq=p.seq;t.job=false;t.running=false;t.status=p.status;t.ref=p.ref;
        if(Number.isInteger(p.round)&&p.round>t.round&&p.round<=4)t.round=p.round;
        event(t,e.from,me,p.status,p.text,p.evidence);
        if(terminal(t))this.notify(t);
      }else{
        if(t.owner!==me||p.seq!==t.seq||e.from!==memberOf(t,t.stage)||t.status==='paused'||t.job)return false;
        if(e.type==='progress'&&['working','reviewing','approval','blocked'].includes(p.status)){
          t.status=p.status;event(t,e.from,me,p.status,p.text);
          if(p.status==='blocked')this.notify(t);
        }else if(e.type==='result'&&['done','pass','fail','question','blocked'].includes(p.verdict)&&
          typeof p.summary==='string'&&refOK(p.ref)&&refOK(p.base)){
          this.handle(t,p);
        }else return false;
      }
      this.db.save(t);return true;
    });
  }
  progress(t,status,text){
    if(t.owner!==this.c.self)this.dispatch(t,'progress',t.owner,{status,text:short(text,550)});
  }
  // Only the originator coordinates transitions and sends new assignments.
  handle(t,r){
    const actor=memberOf(t,t.stage);
    const summary=short(r.summary,720),proof=short(r.evidence,1000),question=short(r.question,320);
    event(t,actor,t.owner,r.verdict,question||summary,proof);
    t.job=false;t.running=false;
    if(r.verdict==='question'||r.verdict==='blocked'){
      if(t.stage!=='clarify'){
        t.before=t.stage;t.original=t.context;t.query=question||summary;
        if(r.verdict==='question'&&t.turns<2){
          t.turns++;this.assign(t,'clarify',t.query);return;
        }
      }
      t.status='question';t.seq++;
      this.broadcast(t,t.status,'需要发起人决策：'+(question||summary));this.notify(t);return;
    }
    if(t.stage==='clarify'&&r.verdict==='done'){
      this.assign(t,t.before,t.original.slice(-1500)+'\n疑问：'+t.query+'\n依据原标准答复：'+summary);return;
    }
    if(t.stage==='build'&&r.verdict==='done'&&proof&&r.ref&&r.base){
      t.ref=r.ref;t.base=r.base;
      this.assign(t,'review','执行者报告（需独立验证）：'+summary+'\n'+proof);
      if(t.worker!==t.owner)this.dispatch(t,'state',t.worker,{status:'reviewing',text:'成果已转交独立验收。',ref:t.ref});
      return;
    }
    if(t.stage==='review'&&r.ref===t.ref&&r.base===t.base&&proof){
      if(r.verdict==='pass'&&r.checked===true){
        t.status='passed';t.seq++;
        this.broadcast(t,'passed','交叉验收通过，未合并或发布。'+summary,proof);
        this.notify(t);return;
      }
      if(r.verdict==='fail'&&t.round<4){
        t.round++;t.turns=0;
        this.assign(t,'build','请修复上一版未通过项：'+summary+'\n'+proof);
        if(t.reviewer!==t.owner)this.dispatch(t,'state',t.reviewer,{status:'working',text:'已退回执行者修复。',ref:t.ref});
        return;
      }
    }
    t.status='question';t.before=t.stage;t.original=t.context;t.seq++;
    t.query=r.verdict==='fail'&&t.round>=4?'三次返工后仍未通过。请决定是否调整要求并另开任务。':'交付或验收证据不充分，请补充说明或人工核对。';
    event(t,t.owner,t.owner,'question',t.query);this.broadcast(t,'question',t.query);this.notify(t);
  }
  action(action,id,text){
    return this.db.tx(()=>{
      const t=this.db.task(id),me=this.c.self;
      check(t&&!t.demo&&!terminal(t),'任务不存在、已结束或为演练记录');
      if(['approve','retry'].includes(action)){
        check(t.job&&t.status===(action==='approve'?'approval':'blocked'),'该任务不在本机等待此操作');
        t.status='queued';event(t,me,me,action,'已加入本机队列');
      }else{
        check(t.owner===me,'仅发起人可以控制该任务');
        if(action==='pause'||action==='cancel'){
          if(action==='pause'){check(t.status!=='paused','已经暂停');t.saved=t.status}
          this.db.retract(t.id);
          this.abort(t);t.job=false;t.running=false;t.seq++;
          t.status=action==='pause'?'paused':'cancelled';
          const note=action==='pause'?'发起人暂停任务':'发起人取消任务';
          event(t,me,me,t.status,note);this.broadcast(t,t.status,note);
        }else if(action==='resume'){
          check(t.status==='paused','此任务未暂停');
          if(t.saved==='question'){t.status='question';event(t,me,me,'resume','恢复等待答复')}
          else this.assign(t,t.stage,t.context);
        }else if(action==='reply'){
          check(t.status==='question','当前没有待回答的问题');
          const a=line(text,600,'答复');event(t,me,me,'reply',a);
          this.assign(t,t.before||t.stage,(t.original||'').slice(-1550)+'\n疑问：'+(t.query||'').slice(0,490)+'\n主人答复：'+a);
        }else throw Error('不支持的操作');
      }
      this.db.save(t);
    });
  }
  abort(t){if(this.active?.id===t.id)this.active.controller.abort()}
  halt(){this.active?.controller.abort()}
  async tick(){
    if(this.active||!this.c.live||this.c.paused)return false;
    const t=this.db.next(this.c.project,this.demo);
    if(!t)return false;
    const controller=new AbortController(),me=this.c.self;
    this.active={id:t.id,controller};
    try{
      this.db.tx(()=>{
        t.status=t.stage==='review'?'reviewing':'working';t.running=true;
        const note=({review:'开始核验交付版本',build:'开始执行',clarify:'从本地需求中核对问题'})[t.stage];
        event(t,me,t.owner,t.status,note);this.progress(t,t.status,note);this.db.save(t);
      });
      const result=await this.runner(structuredClone(t),controller.signal);
      controller.signal.throwIfAborted();
      this.db.tx(()=>{
        const cur=this.db.task(t.id);
        if(!cur.running||cur.seq!==t.seq)return;
        const r={verdict:result.verdict,summary:short(result.summary,720),evidence:short(result.evidence,1000),
          question:short(result.question,320),ref:result.ref||cur.ref,base:result.base||cur.base,checked:result.checked===true};
        check(refOK(r.ref)&&refOK(r.base)&&['done','pass','fail','question','blocked'].includes(r.verdict),'执行结果不符合约定');
        if(cur.owner===me)this.handle(cur,r);
        else{
          cur.running=false;cur.job=false;cur.status=r.verdict==='question'?'question':t.stage==='review'?'reviewing':'working';
          cur.ref=r.ref;cur.base=r.base;event(cur,me,cur.owner,r.verdict,r.question||r.summary,r.evidence);
          this.dispatch(cur,'result',cur.owner,r);
        }
        this.db.save(cur);
      });
    }catch(error){
      this.db.tx(()=>{
        const cur=this.db.task(t.id);if(!cur.running||cur.seq!==t.seq)return;
        cur.running=false;cur.status='blocked';
        const note=controller.signal.aborted?'执行已中断，核对工作树后可重试。':short(error.message,650);
        event(cur,me,me,'blocked',note);this.progress(cur,'blocked','执行受阻，已通知对应成员在本机排查。');this.db.save(cur);this.notify(cur);
      });
    }finally{this.active=null}
    return true;
  }
}
