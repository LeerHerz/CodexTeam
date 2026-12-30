// Optional interactive three-seat lab. Every seat owns a different process,
// profile and loopback port. No seat has access to a user's Codex profile.
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {readFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {root} from './local.mjs';
import {members} from './store.mjs';
import {requireState as must} from './board.mjs';

export const seat=['hub',...members].includes(process.env.CODEX_TEAM_SEAT)?process.env.CODEX_TEAM_SEAT:'';
async function freePort(){
  const s=createServer().listen(0,'127.0.0.1');await once(s,'listening');
  const port=s.address().port;await new Promise(r=>s.close(r));return port;
}
export class Studio {
  constructor(db){
    this.db=db;
    this.ports=db.get('studio-ports');
    this.ready=false;
  }
  state(){return {seat,prepared:!!this.ports,ready:this.ready,busy:this.busy||false,trial:this.db.get('trial'),sample:this.db.get('sample')};}
  pump(){
    if(this.polling||this.busy||!this.ports||Date.now()<(this.next||0))return;
    const sample=this.db.get('sample');
    if(!sample||sample.finished)return;
    this.next=Date.now()+1400;
    if(Date.now()>sample.until){
      this.db.set('sample',{...sample,finished:true,status:'expired'});
      return;
    }
    this.polling=this.readSample(sample).catch(()=>{}).finally(()=>this.polling=null);
  }
  async readSample(sample){
    const team=await this.invoke('alpha');
    const task=team.tasks.find(t=>t.id===sample.id);
    if(!task||this.db.get('sample')?.id!==sample.id||task.version===sample.version)return;
    const timeline=task.events.filter(e=>['create','done','pass','fail','cancel','revise','blocked'].includes(e.type))
      .map(({from,type,round,at,ref,expected,observed})=>({from,type,round,at,ref,expected,observed}));
    this.db.set('sample',{...sample,status:task.status,round:task.round,version:task.version,
      finished:['passed','blocked','question','cancelled'].includes(task.status)||task.revision>1,timeline});
  }
  dir(name){return join(this.db.dir,'local-desks',name);}
  async invoke(name,op,fields={}) {
    const home=this.dir(name),port=this.ports[name];
    const session=JSON.parse(readFileSync(join(home,'session.json'),'utf8'));
    must(session.port===port,'联调端口不一致');
    const data=op==='shutdown'?{action:'stop'}:{...fields,action:'team',op};
    const res=await fetch('http://127.0.0.1:'+port+(op?'/api/action':'/api/state'),{
      method:op?'POST':'GET',headers:{Authorization:'Bearer '+session.token,'Content-Type':'application/json'},
      redirect:'error',signal:AbortSignal.timeout(op?20000:1400),body:op?JSON.stringify(data):undefined});
    const result=await res.json();
    must(res.ok,typeof result.error==='string'?result.error:'无法打开独立联调席位');
    if(!op)must(result.team?.studio?.seat===name,'请核对联调服务身份');
    return op?result.result:result.team;
  }
  async launch(name,window=false){
    must(['hub',...members].includes(name)&&this.ports,'请选择本机联调席位');
    const home=this.dir(name);mkdirSync(home,{recursive:true});
    const exe=window?join(root,'CodexTeam.exe'):process.execPath;
    must(existsSync(exe),'请先构建 Codex Team 桌面程序');
    const env={...process.env,CODEX_HOME:join(home,'offline-profile'),CODEX_TEAM_HOME:home,CODEX_TEAM_PORT:String(this.ports[name]),CODEX_TEAM_SEAT:name};
    for(const k of Object.keys(env))if(/^(?:OPENAI_|SLACK_|ANTHROPIC_|AZURE_|GITHUB_|GH_|GIT_)/i.test(k))delete env[k];
    const child=spawn(exe,window?[]:[join(root,'server.mjs')],{cwd:root,env,stdio:'ignore',windowsHide:!window,detached:true});
    await once(child,'spawn');
    child.unref();
    if(window)return;
    for(let i=0;i<60;i++){
      await delay(110);
      try{return await this.invoke(name);}catch{}
      if(child.exitCode!==null)break;
    }
    throw Error('联调端口未能启动，请检查本机端口占用');
  }
  async prepare(){
    if(!this.ports){
      const ports={};
      for(const role of ['hub','team',...members]){
        let p;do{p=await freePort();}while(Object.values(ports).includes(p));
        ports[role]=p;
      }
      this.db.set('studio-ports',ports);this.ports=ports;
    }
    const start=name=>this.invoke(name).catch(()=>this.launch(name));
    const host=await start('hub');
    if(!host.host.configured)await this.invoke('hub','host',{host:'127.0.0.1',port:this.ports.team,team:'local-studio',standalone:true,confirmed:true});
    else if(!host.host.live)await this.invoke('hub','startHost',{confirmed:true});
    const {host:live}=await this.invoke('hub');
    for(const self of members) {
      const current=await start(self);
      if(!current.paired){
        await this.invoke('hub','invite',{self,confirmed:true});
        const registration=await this.invoke(self,'join',{self,label:'local-'+self,link:live.link,confirmed:true});
        await this.invoke('hub','authorize',{device:registration.device,code:registration.code,confirmed:true});
      }else if(current.pairing) {
        const {code,device}=current.device;
        await this.invoke('hub','authorize',{device,code,confirmed:true});
      }
      await this.invoke(self,'refresh');
      const info=await this.invoke(self);
      must(info.connected&&info.self===self&&info.device.host==='127.0.0.1','联调席位未连接，请检查主机');
    }
    this.ready=true;
    return {ready:true};
  }
  async act({mode,member}) {
    must(!seat&&!this.busy,'联调程序正在处理或当前已经在联调窗口');
    this.busy=true;
    try{
      if(mode==='verify'){
        const {networkTrial}=await import('../test/network-fixture.mjs');
        const result=await networkTrial();
        this.db.set('trial',{...result,at:new Date().toISOString()});
        return result;
      }
      if(mode==='stop'){
        for(const name of [...members,'hub']){
          if(!this.ports)break;
          const state=await this.invoke(name).catch(()=>null);
          if(state){must(!state.pending&&!state.busy,'联调端还有待处理的同步或执行');await this.invoke(name,'shutdown');}
        }
        this.ready=false;return {ready:false};
      }
      if(['prepare','open','openAll','sample'].includes(mode)){
        const result=await this.prepare();
        if(mode==='openAll'){
          for(const self of ['charlie','bravo','alpha'])await this.launch(self,true);
        }
        if(mode==='sample'){
          const previous=this.db.get('sample');
          must(!previous||previous.finished||previous.until<Date.now(),'上一笔示例仍在运行，请查看当前进度');
          const job=await this.invoke('alpha','example');
          const sample={id:job.id,until:job.until,status:'queued',round:1,timeline:[],finished:false};
          this.db.set('sample',sample);
          await Promise.all(['bravo','charlie'].map(k=>this.invoke(k,'example',{job})));
          await this.invoke('alpha','refresh');
          await this.readSample(sample);
          return sample;
        }
        if(mode==='open'){
          must(members.includes(member),'请选择成员');
          await this.launch(member,true);
        }
        return result;
      }
      must(false,'未知本机联调操作');
    }finally{this.busy=false;}
  }
}
