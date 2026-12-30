import {createServer} from 'node:https';
import {Store,members} from './store.mjs';
import {requireState as must,sharedText} from './board.mjs';
import {TeamSpace} from './team-domain.mjs';
import {identity,link,pairingId,sum,teamId,validPort,hex64,serverKeys,endpoint,addresses} from './transport.mjs';
import {a2a,card} from './a2a.mjs';
import {GrantLedger} from './grants.mjs';

const deny=()=>{throw Object.assign(Error('设备未获准加入或已撤销，请核对配对状态'),{code:'DENIED'});};
const publicDevice=({device,label,self,code,created,expires,approved,revoked,kind})=>({device,label,self,code,created,expires,approved,revoked,kind});
export class TeamHub {
  constructor(home,{clock=Date.now,leaseMs}={}) {
    this.store=new Store(home);
    this.clock=clock;this.leaseMs=leaseMs;
    this.profile=this.store.get('host');
    this.activity=new Map();
    this.error='';
  }
  get devices(){return this.store.get('devices',[]);}
  get config(){return this.profile&&link(this.profile);}
  get port(){return this.profile?.port;}
  get live(){return !!this.server?.listening;}
  state() {
    const p=this.profile,now=this.clock();
    if(!p)return {configured:false,addresses:addresses(),error:this.error};
    return {configured:true,addresses:addresses(),live:this.live,error:this.error,team:p.team,
      host:p.host,port:p.port,link:link(p),validTo:p.validTo,card:endpoint(p)+'/.well-known/agent-card.json',
      invites:this.store.get('invites',{}),devices:this.devices.filter(x=>x.approved||x.expires>now).map(publicDevice)};
  }
  async setup({host='127.0.0.1',port=47843,team}) {
    must(!this.profile&&!this.setting,'主机已建立或正在配置，请勿重复创建');
    must(teamId(team) && validPort(port) && addresses().includes(host),'团队名限 1–36 个中英文字、数字、短横线或下划线。请核对端口和本机地址。');
    this.setting=true;
    try{
      const keys=await identity(host);
      this.profile={team,port,host,...keys,enabled:false};
      try{await this.start();}catch(e){this.profile=null;throw e;}
      return this.state();
    }finally{this.setting=false;}
  }
  async start() {
    must(this.profile&&!this.server,'请先创建主机或等待主机停止');
    const config=this.profile;
    const space=new TeamSpace(this.store,config.team,{clock:this.clock,leaseMs:this.leaseMs});
    this.space=space;
    this.ledger=new GrantLedger(space);
    const server=createServer({...serverKeys(config),requestTimeout:30000,headersTimeout:12000,maxHeaderSize:8192},(req,res)=>void this.handle(req,res));
    this.server=server;
    server.maxConnections=96;
    server.keepAliveTimeout=8000;
    try{
      await new Promise((resolve,reject)=>{
        server.once('error',reject);server.listen(config.port,config.host,resolve);
      });
      server.on('error',()=>{this.error='团队监听异常，请检查网络后重新启动主机';});
    }catch{
      this.server=null;throw Error('团队主机无法启动，请检查本机 IP 是否已更改或指定端口是否被占用');
    }
    this.error='';
    config.enabled=true;this.store.set('host',config);
  }
  async resume() {
    if(this.profile?.enabled)try{await this.start();}catch{this.error='团队主机未能恢复，请核对本机地址、端口和 Windows 用户';}
  }
  async stop(save=true) {
    if(save&&this.profile){this.profile.enabled=false;this.store.set('host',this.profile);}
    const server=this.server;
    this.server=null;this.activity.clear();
    if(server)await new Promise(r=>{server.close(r);server.closeAllConnections();});
  }
  async close() {await this.stop(false);this.store.close();}
  invite(self) {
    must(this.live && members.includes(self),'请先启动主机并选择成员');
    const invites=this.store.get('invites',{});
    invites[self]=this.clock()+10*60000;
    this.store.set('invites',invites);
    return {self,expires:invites[self],link:this.config};
  }
  // The verifier and random device id are generated locally on the joining
  // machine. No administrator ever needs to see, copy or send a device secret.
  enroll({self,device,label,verifier,team,kind='member'}) {
    must(team===this.profile.team && members.includes(self)&&['member','agent'].includes(kind)&&
      typeof device==='string' && /^[a-f0-9-]{36}$/.test(device)&&hex64(verifier),'设备配对信息无效');
    const now=this.clock(),name=sharedText(label,42,'设备昵称');
    const old=this.devices.filter(d=>d.approved||d.expires>now);
    const existing=old.find(x=>x.device===device||x.verifier===verifier);
    if(existing){
      if(existing.revoked||existing.verifier!==verifier||existing.device!==device||existing.self!==self||existing.kind!==kind)deny();
      return publicDevice(existing);
    }
    const until=this.store.get('invites',{})[self];
    must(until>now,'该席位没有有效邀请。请管理员在主机上开放 10 分钟配对。');
    must(old.filter(x=>!x.approved).length<18,'待核对设备过多，请管理员先处理');
    const item={self,device,label:name,verifier,kind,created:now,expires:until,code:pairingId(self,device,verifier)};
    this.store.set('devices',[...old,item]);
    return publicDevice(item);
  }
  authorize(device,code,approve) {
    const list=this.devices, item=list.find(x=>x.device===device);
    must(item&&!item.revoked&&item.code===code,'设备或配对码不匹配');
    if(approve) {
      must(!item.approved && item.expires>this.clock(),'邀请已失效或已处理');
      item.approved=this.clock();
      this.store.set('invites',{...this.store.get('invites',{}),[item.self]:0});
      for(const row of list)if(row.self===item.self&&!row.approved)row.expires=0;
    }else{
      item.revoked=this.clock();item.expires=0;
      this.activity.delete(device);
    }
    this.store.set('devices',list);
    return publicDevice(item);
  }
  authenticate(header) {
    const m=/^Bearer ([a-f0-9]{64})$/.exec(header||'');
    if(!m)deny();
    const verifier=sum(m[1]);
    const d=this.devices.find(x=>x.verifier===verifier&&x.approved&&!x.revoked);
    if(!d)deny();
    return d;
  }
  presence() {
    const now=this.clock();
    return Object.fromEntries(members.map(k=>{
      const devices=this.devices.filter(d=>d.approved&&!d.revoked&&d.self===k);
      const last=Math.max(0,...devices.map(d=>this.activity.get(d.device)||0));
      return [k,{devices:devices.length,last,online:!!last&&now-last<18000}];
    }));
  }
  operation(d,x) {
    const s=this.space;
    if(d.kind!=='member')deny();
    switch(x.op) {
      case 'sync':return {self:d.self,device:d.device,project:s.project,leaseMs:s.board.leaseMs,now:this.clock(),
        detailImages:true,tasks:s.list(d.self),peers:this.presence(),exchange:this.ledger.state(d.self)};
      case 'claim':return {grant:s.claim(d,x.job,x.authority)};
      case 'renew':return {renewed:s.session(d).renew(x.grant)};
      case 'send':return {ack:s.send(d,x.command,x.files)};
      case 'detailImage':return s.detailImage(d,x);
      case 'receipt':return {ack:s.receipt(d,x.command)};
      case 'note':return s.note(d,x);
      case 'plan':return s.plan(d,x);
      case 'assets':return this.ledger.act(d,x);
      default:throw Object.assign(Error('不支持的团队请求'),{code:'CONFLICT'});
    }
  }
  async handle(req,res) {
    const reply=(status,x)=>{
      if(res.destroyed||res.headersSent)return;
      res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',
        'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(x));
    };
    try{
      const {url,method,headers}=req;
      if(url==='/.well-known/agent-card.json'&&method==='GET')return reply(200,card(endpoint(this.profile)));
      if(headers.origin||headers['sec-fetch-site']==='cross-site')deny();
      if(method!=='POST'||!['/enroll','/api/team','/a2a'].includes(url))return reply(404,{error:'入口不存在'});
      if(!/^application\/(?:a2a\+)?json\b/i.test(headers['content-type']||''))return reply(415,{error:'需要 JSON 请求'});
      const d=url==='/enroll'?null:this.authenticate(headers.authorization);
      const max=url==='/enroll'?2048:url==='/a2a'?64512:20*1024*1024;
      const chunks=[];let len=0;
      for await(const part of req) {
        len+=part.length;
        if(len>max)return reply(413,{error:'请求体过大'});
        chunks.push(part);
      }
      let data;
      try{data=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{
        return url==='/a2a'?reply(200,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'JSON 解析失败'}}):reply(400,{error:'无效 JSON'});
      }
      if(!this.live)deny();
      if(!d)return reply(200,this.enroll(data));
      this.authenticate(headers.authorization);
      this.activity.set(d.device,this.clock());
      if(url==='/a2a') {
        return reply(200,await a2a(this.space,d,data,{version:headers['a2a-version'],alive:()=>!res.destroyed&&this.live,
          authorized:()=>!!this.authenticate(headers.authorization)}));
      }
      return reply(200,this.operation(d,data));
    }catch(e){
      if(e.code==='DENIED')return reply(403,{error:e.message});
      if(e.code==='CONFLICT')return reply(409,{error:e.message.slice(0,250)});
      return reply(400,{error:'团队请求无法处理，请核对参数或主机存储'});
    }
  }
}
