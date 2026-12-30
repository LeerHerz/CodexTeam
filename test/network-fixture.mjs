// Process-level fixture shared by release tests and the local connectivity
// check. No real user profile, CLI login, third party service or project.
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:net';
import {createInterface} from 'node:readline';
import {mkdtempDisposableSync,readFileSync,mkdirSync,realpathSync} from 'node:fs';
import {join,dirname,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

const root=fileURLToPath(new URL('../',import.meta.url));
export async function freshPort(){
  const s=createServer().listen(0,'127.0.0.1');await once(s,'listening');
  const port=s.address().port;await new Promise(r=>s.close(r));return port;
}
const assert=(ok,text)=>{if(!ok)throw Error(text);};
export async function fixture(){
  const parent=realpathSync(tmpdir());
  const tmp=mkdtempDisposableSync(join(parent,'ct-a2a-'));
  const all=[];
  async function boot(name){
    const home=join(tmp.path,name);mkdirSync(home,{recursive:true});
    const port=await freshPort(),url='http://127.0.0.1:'+port;
    const env={USERPROFILE:tmp.path,HOME:tmp.path,LOCALAPPDATA:tmp.path,TEMP:tmp.path,TMP:tmp.path,
      CODEX_HOME:join(tmp.path,name+'-no-account'),CODEX_TEAM_HOME:home,CODEX_TEAM_PORT:String(port),
      SystemRoot:process.env.SystemRoot,PATH:process.env.PATH||'',GIT_CONFIG_GLOBAL:join(tmp.path,'empty.gitconfig'),
      GIT_CONFIG_NOSYSTEM:'1',GIT_ALLOW_PROTOCOL:'file'};
    const start=file=>spawn(process.execPath,[join(root,file)],{cwd:root,env,windowsHide:true,stdio:['pipe','pipe','ignore']});
    const server=start('server.mjs');
    let mcp,lines,seq=0;
    const exited=once(server,'exit');
    const device={name,home,port,url,pid:server.pid,env};
    let token;
    async function call(data) {
      const result=await fetch(url+(data?'/api/action':'/api/state'),{method:data?'POST':'GET',headers:{
        Authorization:'Bearer '+token,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined,redirect:'error',signal:AbortSignal.timeout(60000)});
      const value=await result.json();
      if(!result.ok)throw Error(value.error||'本机服务调用失败');
      return value;
    }
    const action=async(op,fields={})=>(await call({...fields,op,action:'team'})).result;
    async function rpc(method,params) {
      const id=++seq;
      mcp.stdin.write(JSON.stringify({id,jsonrpc:'2.0',method,params})+'\n');
      const line=await lines.next();
      assert(!line.done&&!line.value.includes(token),'MCP 通信中断或令牌泄露');
      const data=JSON.parse(line.value);assert(data.id===id&&!data.error,'MCP 请求未执行');
      return data.result;
    }
    async function toolContent(name,args={}){
      if(!mcp){
        mcp=start('mcp.mjs');
        lines=createInterface({input:mcp.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
        await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'network-test',version:'1'}});
        mcp.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      }
      const result=await rpc('tools/call',{name,arguments:args});
      if(result.isError)throw Error(result.content[0].text);
      return result.content;
    }
    const tool=async(name,args)=>JSON.parse((await toolContent(name,args))[0].text);
    async function stop(){
      if(mcp&&mcp.exitCode===null){const ended=once(mcp,'exit');mcp.stdin.end();await ended;}
      if(server.exitCode!==null||server.signalCode!==null)return;
      try{await call({action:'stop'});}catch{if(server.exitCode===null)server.kill();}
      await exited;
    }
    Object.assign(device,{call,act:action,tool,toolContent,stop,
      refresh:async()=>{await action('refresh');return (await call()).team;},
      task:async id=>(await tool('team_a2a_get',{id})).task,
      a2a:async(method,params)=>action('rpc',{packet:{id:randomUUID(),jsonrpc:'2.0',method,params}})});
    all.push(device);
    for(let i=0;i<130;i++){
      if(server.exitCode!==null)break;
      try{
        const session=JSON.parse(readFileSync(join(home,'session.json'),'utf8'));
        if(session.pid===server.pid&&session.port===port){token=session.token;await call();return device;}
      }catch{}
      await delay(80);
    }
    throw Error('测试服务未启动');
  }
  async function startTeam(){
    const [host,a,b,c]=await Promise.all(['hub','alpha','bravo','charlie'].map(boot));
    const {link}=await host.act('host',{host:'127.0.0.1',port:await freshPort(),team:'integration',standalone:true,confirmed:true});
    for(const device of [a,b,c]) {
      await host.act('invite',{self:device.name,confirmed:true});
      const result=await device.act('join',{self:device.name,label:'qa-'+device.name,link,confirmed:true});
      assert(!(await device.call()).team.connected,'设备未经批准已加入');
      await host.act('authorize',{device:result.device,code:result.code,confirmed:true});
      assert((await device.refresh()).connected,'批准后未能加入');
    }
    return {host,a,b,c,link};
  }
  async function close(){
    await Promise.all(all.map(d=>d.stop()));
    assert(dirname(realpathSync(tmp.path))===parent&&/^ct-a2a-[\w-]{6}$/.test(basename(tmp.path)),'临时目录校验失败');
    tmp.remove();
  }
  return {path:tmp.path,boot,startTeam,close};
}
export async function networkTrial(){
  const f=await fixture();
  try{
    const {a,b,c,host}=await f.startTeam();
    const pids=[a.pid,b.pid,c.pid,host.pid];
    assert(new Set(pids).size===4,'客户端或主机未独立运行');
    const spec={kind:'document',title:'确认奖励规则',criteria:'说明切换日、重复提交和恢复策略',worker:'bravo',reviewer:'charlie'};
    const message={messageId:randomUUID(),role:'ROLE_USER',parts:[{data:spec}]};
    const first=await a.a2a('SendMessage',{message,configuration:{returnImmediately:true}});
    const id=first.result?.task?.id;
    assert(id,'A2A 派单未返回任务');
    const again=await a.a2a('SendMessage',{message,configuration:{returnImmediately:true}});
    assert(again.result?.task?.id===id,'相同消息产生了重复任务');
    const current=await b.task(id);
    await b.tool('team_a2a_submit',{id,version:current.version,verdict:'question',summary:'何时切换日期？'});
    const question=await a.task(id);
    assert(question.canReply,'发起人没有收到问题');
    await a.tool('team_a2a_control',{id,version:question.version,op:'reply',text:'按 UTC 零点切换。'});
    await a.stop();
    const build=async text=>{
      const task=await b.task(id);
      assert(task.canSubmit,'执行端未获得任务');
      await b.tool('team_a2a_submit',{id,version:task.version,verdict:'done',summary:'交付规则文档',body:text,evidence:'以交付正文逐项核对'});
    };
    const review=async pass=>{
      const task=await c.task(id);
      const body=task.events.findLast(e=>e.type==='done').body;
      const valid=body.includes('UTC')&&body.includes('去重')&&body.includes('重启');
      assert(valid===pass,'实测正文与检查结论不符');
      await c.tool('team_a2a_submit',{id,version:task.version,verdict:valid?'pass':'fail',ref:task.ref,
        expected:'应写明 UTC 切日、去重和重启恢复',observed:body,summary:valid?'规则齐全':'缺少重复与重启规则',
        evidence:'独立读取交付正文，依次核对三项',checked:true});
      return task.ref;
    };
    await build('采用 UTC 零点。');
    const v1=await review(false);
    await build('UTC 零点切换，按用户和日期去重，重启后恢复记录。');
    const v2=await review(true);
    assert(v1!==v2,'不同交付版本相同');
    const restarted=await f.boot('alpha');
    const final=await restarted.task(id);
    const status=await restarted.a2a('GetTask',{id,historyLength:2});
    assert(status.result?.status.state==='TASK_STATE_COMPLETED'&&status.result.artifacts.length===2,'A2A 未查到两轮交付');
    assert(final.status==='passed'&&final.round===2&&final.notes.length===0,'重启后未补收完整任务');
    return {id,status:final.status,round:final.round,first:v1,second:v2,peers:3,hub:true,
      ownerOffline:true,ownerRestarted:restarted.pid!==a.pid,repeatedMessageDeduplicated:true,
      timeline:final.events.map(e=>({from:e.from,type:e.type,at:e.at,round:e.round})),models:0};
  }finally{await f.close();}
}
