import {randomUUID} from 'node:crypto';
import {members} from './store.mjs';
import {LocalBoard,requireState as must,sharedText,spec,assignee} from './board.mjs';
import {taskId} from './engine.mjs';
import {sum} from './transport.mjs';
import {saveImages,readImage} from './task-images.mjs';

export const visible=(t,actor)=>!!t && [t.owner,t.worker,t.reviewer].includes(actor);
export const validTask=id=>typeof id==='string' && /^T-[A-F0-9]{12}$/.test(id);
export const commandId=()=>randomUUID();
export function noteText(x) {
  return sharedText(x,1800,'任务留言');
}
const cleanSpec=x=>spec({
  kind:x?.kind||'document',title:x?.title,criteria:x?.criteria,images:x?.images,worker:x?.worker,reviewer:x?.reviewer,
  priority:x?.priority,dependencies:x?.dependencies,contextId:x?.contextId,workflow:x?.workflow,group:x?.group,selection:x?.selection
});
export class TeamSpace {
  constructor(store,team,{clock=Date.now,leaseMs=60000}={}) {
    this.store=store;this.clock=clock;this.team=team;
    this.project='a2a.'+sum(team).slice(0,20);
    this.board=new LocalBoard(store,{project:this.project,clock,leaseMs});
    this.sequence=store.get('change',0);
    this.db=store.db;
    this.db.exec(`CREATE TABLE IF NOT EXISTS team_events(
      actor TEXT, device TEXT, eid TEXT, digest TEXT, data TEXT, PRIMARY KEY(actor,device,eid));
      CREATE TABLE IF NOT EXISTS team_notes(
      id TEXT PRIMARY KEY, task TEXT NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS team_notes_by_task ON team_notes(task);`);
  }
  change() {this.store.set('change',++this.sequence);}
  once(device,eventId,body,work) {
    must(typeof eventId==='string' && eventId.length>=1 && eventId.length<=150 && !/[\u0000-\u001f]/.test(eventId),'操作缺少有效的去重编号');
    const key=[device.self,device.device,eventId];
    const digest=sum(JSON.stringify(body));
    return this.store.tx(()=>{
      const old=this.db.prepare('SELECT digest,data FROM team_events WHERE actor=? AND device=? AND eid=?').get(...key);
      if(old){must(old.digest===digest,'同一请求编号不可更改内容');return JSON.parse(old.data);}
      const result=work();
      this.db.prepare('INSERT INTO team_events VALUES(?,?,?,?,?)').run(...key,digest,JSON.stringify(result));
      this.change();
      return result;
    });
  }
  list(actor) {
    return this.board.list().filter(t=>visible(t,actor)).map(t=>{
      const notes=this.db.prepare('SELECT data FROM team_notes WHERE task=? ORDER BY rowid').all(t.id).map(r=>JSON.parse(r.data));
      return {...t,notes,updatedAt:notes.at(-1)?.at>t.updatedAt?notes.at(-1).at:t.updatedAt};
    });
  }
  task(actor,id) {
    must(validTask(id),'无效的任务编号');
    const task=this.list(actor).find(t=>t.id===id);
    must(task,'没有找到可访问的任务');
    return task;
  }
  session(device) {
    return this.board.session(device.self,device.device);
  }
  claim(device,job,authority) {
    must(['owner','auto','manual'].includes(authority),'缺少本机接单依据');
    const t=this.board.load().get(job?.id);
    if(!t||t.kind!=='code'||assignee(t)!==device.self)return null;
    must(authority!=='owner'||t.owner===device.self,'本人发起的授权仅限本人任务');
    const result=this.session(device).claim({id:job.id,project:this.project,version:job.version},authority);
    if(result)this.change();
    return result;
  }
  detailImage(device,{id,digest}) {
    return readImage(this.store,this.task(device.self,id),digest,device.self);
  }
  send(device,packet,files) {
    const source=this.session(device);
    must(packet?.project===this.project && typeof packet.eventId==='string','任务项目不匹配');
    const cmd={...packet};
    if(cmd.action==='create'||cmd.action==='revise') {
      cmd.spec=cleanSpec(packet.spec);
      const ack=source.receipt(cmd);
      if(ack)return ack;
      for(const dependency of cmd.spec.dependencies)this.task(device.self,dependency);
      if(cmd.spec.selection) {
        const s=this.store.get('selection:'+cmd.spec.selection);
        must(s?.by===device.self && [cmd.spec.worker,cmd.spec.reviewer].includes(s.owner),'选稿记录不可用或未将素材主人纳入需求');
      }
      const previous=cmd.action==='revise'?this.task(device.self,cmd.id):null;
      must(!previous?.images?.length||cmd.spec.images!==undefined,'请更新 Codex Team 后再修订带有图片的任务');
      if(cmd.spec.images?.length||files?.length){
        return this.store.tx(()=>{
          const result=source.send(cmd);
          saveImages(this.store,cmd,files,previous);
          this.change();
          return result;
        });
      }
    }
    const result=source.send(cmd);
    this.change();
    return result;
  }
  receipt(device,packet) {
    const cmd=['create','revise'].includes(packet?.action)?{...packet,spec:cleanSpec(packet.spec)}:packet;
    return this.session(device).receipt(cmd);
  }
  note(device,{id,eventId,text,replyTo}) {
    return this.once(device,eventId,{id,text,replyTo},()=>{
      const t=this.task(device.self,id);
      const message={noteId:randomUUID(),id,from:device.self,text:noteText(text),at:new Date(this.clock()).toISOString()};
      if(replyTo){
        must(t.notes.some(n=>n.noteId===replyTo),'找不到所回复的留言');
        message.replyTo=replyTo;
      }
      this.db.prepare('INSERT INTO team_notes VALUES(?,?,?)').run(message.noteId,id,JSON.stringify(message));
      return message;
    });
  }
  plan(device,{eventId,goal,items,workflow}) {
    return this.once(device,eventId,{goal,items,workflow},()=>{
      const group=sharedText(goal,120,'需求目标');
      must(Array.isArray(items)&&items.length>=1&&items.length<=24,'一次可以拆分为 1–24 项');
      const map=new Map(), queued=new Map();
      for(const item of items) {
        must(typeof item?.key==='string' && /^[a-z][a-z0-9_-]{0,20}$/i.test(item.key) && !map.has(item.key),'请给每个子任务指定不同的英文代号');
        map.set(item.key,taskId());
      }
      const contextId=randomUUID();
      const add=(item,path=[])=>{
        const {key,after=[]}=item;
        if(queued.has(key))return;
        must(!path.includes(key),'循环依赖 '+[...path,key].join(' → '));
        must(Array.isArray(after) && after.length<=24 && new Set(after).size===after.length,'前置代号无效');
        for(const ref of after) {
          must(map.has(ref),'找不到前置子任务 '+String(ref).slice(0,30));
          add(items.find(t=>t.key===ref),[...path,key]);
        }
        const spec=cleanSpec({...item,dependencies:after.map(k=>map.get(k)),group,contextId,workflow});
        const result=this.send(device,{id:map.get(key),action:'create',version:0,spec,eventId:commandId(),project:this.project});
        queued.set(key,{key,...result});
      };
      for(const item of items)add(item);
      return {contextId,group,tasks:[...queued.values()]};
    });
  }
  stats(actor) {
    return summary(this.list(actor),this.clock());
  }
}
export function summary(items,now=Date.now()) {
  const count=fn=>items.filter(fn).length;
  const byAssignee=Object.fromEntries(members.map(k=>[k,count(t=>assignee(t)===k && !['passed','cancelled'].includes(t.status))]));
  const attempts=items.flatMap(t=>t.attempts||[]);
  const durations=attempts.filter(a=>a.finishedAt).map(a=>Math.max(0,Date.parse(a.finishedAt)-Date.parse(a.startedAt)));
  const waiting=items.filter(t=>t.status==='queued').map(t=>Math.max(0,now-Date.parse(t.updatedAt)));
  return {total:items.length,byAssignee,passed:count(t=>t.status==='passed'),active:count(t=>['working','reviewing'].includes(t.status)),
    blocked:count(t=>['blocked','question'].includes(t.status)||t.waitingFor?.length>0),manual:attempts.filter(a=>a.authorization==='manual').length,
    attempts:attempts.length,reviewFailures:items.reduce((n,t)=>n+t.events.filter(e=>e.type==='fail').length,0),
    workSeconds:Math.round(durations.reduce((a,b)=>a+b,0)/1000),oldestWaitSeconds:Math.round(Math.max(0,...waiting)/1000)};
}
