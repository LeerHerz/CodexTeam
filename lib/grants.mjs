// Content can be obtained only from a named grant for an authenticated project
// participant. Blob bytes are never included in the board or the activity feed.
import {randomUUID} from 'node:crypto';
import {members} from './store.mjs';
import {requireState as must,sharedText} from './board.mjs';
import {hex64,sum} from './transport.mjs';
export const scopes=['preview','original','source','prompt','history'];
export const requestNumber=x=>Number.isSafeInteger(x)&&x>=1&&x<1000000;
const allowedFile=/^[^\\/:*?"<>|\u0000-\u001f]{1,125}\.(png|jpe?g|gif|bmp|psd|psb|aseprite|kra|blend|txt|json)$/i;
const maxByteSize=12*1024*1024;
const png=Buffer.from('89504e470d0a1a0a','hex');
export function checkPayload(x,scope) {
  must(x && hex64(x.digest)&&hex64(x.master)&&requestNumber(x.number)&&allowedFile.test(x.name)&&
    typeof x.bytes==='string' && x.bytes.length<=maxByteSize*1.35,'素材标识、类型或大小无效');
  const raw=Buffer.from(x.bytes,'base64');
  must(raw.length>0&&raw.length<=maxByteSize&&sum(raw)===x.digest,'附件校验失败，请重新选择原件');
  if(scope==='preview')must(raw.length<=512*1024 && raw.subarray(0,8).equals(png)&&raw.length>24 &&
    raw.readUInt32BE(16)<=480 && raw.readUInt32BE(20)<=480 && /\.png$/i.test(x.name),'只接受不超过 480 像素的 PNG 预览');
  if(scope==='original'){
    const meta=x.image;
    must(x.digest===x.master&&/\.(png|jpe?g|gif|bmp)$/i.test(x.name)&&!x.name.startsWith('.')&&
      !/^(?:con|nul|prn|aux|com[0-9]|lpt[0-9])\./i.test(x.name),'原图版本不一致或文件名无效');
    must(meta&&Number.isInteger(meta.width)&&Number.isInteger(meta.height)&&meta.width>0&&meta.height>0&&
      meta.width*meta.height<=48000000&&typeof meta.alpha==='boolean'&&
      meta.format===x.name.split('.').at(-1).toLowerCase().replace(/^jpg$/,'jpeg'),'原图规格缺失或格式不符');
  }
  if(scope==='prompt'||scope==='history') {
    must(/\.txt$/i.test(x.name),'只允许已整理的文字摘要');
    sharedText(raw.toString('utf8'),2000,'授权摘要');
  }
  if(scope==='source')must(/\.(psd|psb|aseprite|kra|blend)$/i.test(x.name),'源工程格式不在许可列表中');
  return raw;
}
function stateOf(ticket,now) {
  return ticket.status==='revoked'||ticket.status==='declined'?ticket.status:ticket.until<=now?'expired':ticket.status;
}
const current=(ticket,now)=>stateOf(ticket,now)==='granted';
export class GrantLedger {
  constructor(space) {
    this.space=space;this.db=space.db;this.now=space.clock;
    space.board.assetReceipt=(t,result)=>this.assetReceipt(t,result);
    this.db.exec(`CREATE TABLE IF NOT EXISTS share_requests(id TEXT PRIMARY KEY,body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS shared_bytes(request TEXT,number INTEGER,bytes BLOB NOT NULL, PRIMARY KEY(request,number));
      CREATE TABLE IF NOT EXISTS shared_checks(request TEXT,number INTEGER,device TEXT,checked INTEGER NOT NULL,
        PRIMARY KEY(request,number,device));
      CREATE TABLE IF NOT EXISTS share_log(id INTEGER PRIMARY KEY,actor TEXT,owner TEXT,recipient TEXT,body TEXT NOT NULL);`);
  }
  find(id) {
    const row=typeof id==='string' && this.db.prepare('SELECT body FROM share_requests WHERE id=?').get(id);
    return row?JSON.parse(row.body):null;
  }
  save(t){this.db.prepare('INSERT OR REPLACE INTO share_requests VALUES(?,?)').run(t.id,JSON.stringify(t));}
  audit(actor,t,op,outcome,items=[]) {
    const entry={actor,op,request:t.id,owner:t.owner,to:t.to,task:t.task,scope:t.scope,
      at:new Date(this.now()).toISOString(),outcome,versions:items.map(x=>({number:x.number,digest:x.digest,master:x.master}))};
    this.db.prepare('INSERT INTO share_log(actor,owner,recipient,body) VALUES(?,?,?,?)').run(actor,t.owner,t.to,JSON.stringify(entry));
  }
  state(self) {
    const now=this.now();
    const requests=this.db.prepare('SELECT body FROM share_requests ORDER BY rowid DESC').all().map(row=>JSON.parse(row.body))
      .filter(x=>[x.owner,x.to].includes(self)).map(x=>({...x,status:stateOf(x,now)}));
    const selections=this.db.prepare("SELECT v FROM kv WHERE k LIKE 'selection:%' ORDER BY rowid DESC").all()
      .map(row=>JSON.parse(row.v)).filter(x=>[x.owner,x.by].includes(self));
    const audit=this.db.prepare('SELECT body FROM share_log WHERE actor=? OR owner=? OR recipient=? ORDER BY id DESC LIMIT 100')
      .all(self,self,self).map(row=>JSON.parse(row.body));
    return {requests,selections,audit};
  }
  act(device,x) {
    const self=device.self;
    const t=this.find(x.id);
    try{
      if(x.action==='get')return this.read(device,t,x);
      if(x.action==='verified')return this.verified(device,t,x);
      must(['request','grant','decline','revoke','select'].includes(x.action),'未知素材操作');
      return this.space.once(device,x.eventId,x,()=>{
        if(x.action==='request')return this.request(self,x);
        must(t && [t.owner,t.to].includes(self),'未找到可访问的授权记录');
        if(x.action==='select')return this.select(self,t,x);
        must(t.owner===self,'只有资料主人可以授权或撤销');
        if(x.action==='revoke') {
          must(current(t,this.now())||t.status==='pending','该请求不能再撤销');
          t.status='revoked';
        }else {
          must(stateOf(t,this.now())==='pending','请求已关闭或已过期');
          if(x.action==='decline'){
            t.status='declined';
            t.response=x.response?sharedText(x.response,300,'处理说明'):'主人未授权';
          }else{
            this.grant(t,x);
          }
        }
        t.updatedAt=this.now();this.save(t);
        this.audit(self,t,x.action,t.status,t.items||[]);
        return {id:t.id,status:t.status};
      });
    }catch(e) {
      if(t)this.audit(self,t,['request','grant','get','verified','select','revoke','decline'].includes(x.action)?x.action:'unknown','denied');
      throw e;
    }
  }
  request(self,x) {
    const task=this.space.task(self,x.task);
    must(members.includes(x.owner) && x.owner!==self &&
      [task.worker,task.reviewer,task.owner].includes(x.owner) && task.status!=='cancelled','只能向同一有效任务的另一位成员申请');
    must(scopes.includes(x.scope),'资料范围无效');
    const t={id:randomUUID(),task:task.id,revision:task.revision,owner:x.owner,to:self,
      scope:x.scope,purpose:sharedText(x.purpose,240,'用途'),query:sharedText(x.query,240,'查找范围'),
      status:'pending',created:this.now(),until:this.now()+48*3600000,targets:[]};
    if(x.scope!=='preview'){
      const preview=this.find(x.preview);
      must(preview?.scope==='preview'&&preview.owner===t.owner&&preview.to===self&&preview.task===x.task&&
        preview.revision===t.revision&&current(preview,this.now()),'请先取得对应任务和版本的有效预览授权');
      must(Array.isArray(x.numbers)&&x.numbers.length&&x.numbers.length<=24&&new Set(x.numbers).size===x.numbers.length,'请指定所需的预览编号');
      t.preview=preview.id;
      t.targets=x.numbers.map(number=>{
        const item=preview.items.find(i=>i.number===number);
        must(item,'预览中没有指定编号');
        return {number,master:item.master};
      });
    }
    this.save(t);
    this.audit(self,t,'request','pending');
    return {id:t.id,status:t.status};
  }
  validRevision(t) {
    const task=this.space.task(t.to,t.task);
    must(task.revision===t.revision && task.status!=='cancelled' &&
      [task.worker,task.reviewer,task.owner].includes(t.owner),'需求已修订、已取消或成员已变更，请重新申请');
  }
  grant(t,x) {
    this.validRevision(t);
    must(x.confirmed===true && Number.isInteger(x.minutes)&&x.minutes>=1&&x.minutes<=7*24*60,'请明确授权，时长为 1 分钟至 7 天');
    must(Array.isArray(x.items)&&x.items.length&&x.items.length<=24&&new Set(x.items.map(i=>i.number)).size===x.items.length,'请选择 1–24 项不同的素材');
    if(t.preview)must(current(this.find(t.preview),this.now()),'关联预览已到期或撤销，请重新申请');
    t.items=x.items.map(x=>{
      if(t.scope!=='preview')must(t.targets.some(e=>x.number===e.number&&x.master===e.master),'未申请此版本，不能传输');
      const raw=checkPayload(x,t.scope);
      this.db.prepare('INSERT INTO shared_bytes VALUES(?,?,?)').run(t.id,x.number,raw);
      const item={number:x.number,master:x.master,digest:x.digest,size:raw.length,name:x.name,
        label:sharedText(x.label,110,'素材名称'),status:['draft','adopted','reference'].includes(x.status)?x.status:'draft'};
      if(t.scope==='original'){
        const {width,height,alpha,format}=x.image;
        item.image={width,height,alpha,format};
      }
      return item;
    });
    t.status='granted';t.until=this.now()+x.minutes*60000;
  }
  read(device,t,{number}) {
    const self=device.self;
    must(t && t.to===self && current(t,this.now()),'没有有效下载授权或已被撤销');
    this.validRevision(t);
    const item=t.items.find(i=>i.number===number);
    must(item,'本次授权不含该编号');
    const row=this.db.prepare('SELECT bytes FROM shared_bytes WHERE request=? AND number=?').get(t.id,number);
    must(row&&sum(row.bytes)===item.digest,'共享原件缺失或校验失败，请联系资料主人');
    this.audit(self,t,'get','delivered',[item]);
    if(t.scope==='original')this.db.prepare('INSERT OR IGNORE INTO shared_checks VALUES(?,?,?,0)').run(t.id,number,device.device);
    return {...item,scope:t.scope,bytes:Buffer.from(row.bytes).toString('base64')};
  }
  verified(device,t,x){
    must(t?.scope==='original'&&t.to===device.self&&current(t,this.now()),'无有效原图权限');
    this.validRevision(t);
    const item=t.items.find(i=>i.number===x.number);
    must(item&&item.digest===x.digest&&['width','height','alpha','format'].every(k=>item.image[k]===x.image?.[k]),'原图在复核端的规格不一致');
    const ok=this.db.prepare('UPDATE shared_checks SET checked=1 WHERE request=? AND number=? AND device=?').run(t.id,x.number,device.device);
    must(ok.changes===1,'请在本机先取得对应原图');
    this.audit(device.self,t,'verified','checked',[item]);
    return {checked:true};
  }
  assetReceipt(task,result) {
    const review=task.stage==='review';
    const original=review&&task.events.findLast(e=>e.type==='done'&&e.ref===task.ref)?.material;
    if(result.verdict==='fail')return original;
    const t=this.find(review?original?.request:result.assetRequest);
    must(t?.scope==='original'&&t.task===task.id&&t.owner===task.worker&&t.to===task.reviewer&&
      t.revision===task.revision&&current(t,this.now()),'请先让本轮验收者申请原图，由执行者授权对应版本');
    const items=t.items.map(i=>({number:i.number,digest:i.digest,image:i.image}));
    if(review){
      must(JSON.stringify(original.items)===JSON.stringify(items),'待验素材的版本发生变化');
      const read=this.db.prepare('SELECT 1 FROM shared_checks WHERE request=? AND number=? AND checked=1');
      must(items.every(i=>read.get(t.id,i.number)),'请先在「素材与选稿」读取全部原图并核对规格');
    }
    return {request:t.id,items};
  }
  select(self,t,x) {
    must(t.to===self&&t.scope==='preview'&&current(t,this.now()),'仅预览获准人可选稿');
    this.validRevision(t);
    must(Array.isArray(x.choices)&&x.choices.length&&x.choices.length<=24&&new Set(x.choices.map(c=>c.number)).size===x.choices.length,'请选择不同编号并填写采用范围');
    const entries=x.choices.map(c=>{
      const item=t.items.find(i=>i.number===c.number);
      must(item,'预览不包含此版本');
      return {number:item.number,master:item.master,use:sharedText(c.use,140,'采用范围')};
    });
    const selection={id:randomUUID(),preview:t.id,task:t.task,revision:t.revision,owner:t.owner,by:self,at:this.now(),entries,
      reason:sharedText(x.reason,500,'本次取舍依据')};
    this.space.store.set('selection:'+selection.id,selection);
    this.audit(self,t,'select','recorded',entries);
    return selection;
  }
}
