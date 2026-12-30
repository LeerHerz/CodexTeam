// An optional stdio client for another local agent process. Pairing is a
// separate operation. No command line flag accepts a password or bearer token.
import {createInterface} from 'node:readline';
import {randomUUID} from 'node:crypto';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {dir} from '../lib/local.mjs';
import {members,opaque,winSecret} from '../lib/store.mjs';
import {Wire,parseLink,sum,pairingId} from '../lib/transport.mjs';
import {sharedText,requireState as must} from '../lib/board.mjs';
const [mode,profile='default']=process.argv.slice(2);
const emit=data=>process.stdout.write(JSON.stringify(data)+'\n');
const errorText=e=>e.code==='DENIED'?'设备未获准，请在主机上核对设备或重新配对':
  e.code==='CONFLICT'?e.message:'请核对团队地址、连接状态、本机用户及 JSON 请求';
async function main(){
  must(/^[a-z][a-z0-9_-]{0,40}$/i.test(profile)&&['pair','status','card','rpc'].includes(mode),'用法：a2a-client.mjs pair|status|card|rpc [profile]');
  const home=join(dir,'a2a','external'),file=join(home,'agent-'+profile+'.json');
  const input=()=>createInterface({input:process.stdin,crlfDelay:Infinity});
  if(mode==='pair'){
    must(!existsSync(file),'已有本机设备记录。可用 status 查看配对码，或使用另一个本机名称。');
    for await(const line of input()){
      const {link,self,label}=JSON.parse(line);
      const target=parseLink(link);
      must(members.includes(self),'成员须为 alpha、bravo 或 charlie');
      const name=sharedText(label,42,'Agent 名称');
      const device=randomUUID(),secret=opaque(),verifier=sum(secret);
      const registration={self,label:name,device,code:pairingId(self,device,verifier)};
      const secured={...registration,target,protected:winSecret(secret,true)};
      mkdirSync(home,{recursive:true});
      const wire=new Wire(target,secret);
      try{
        const reply=await wire.call('/enroll',{self,device,label:name,verifier,team:target.team,kind:'agent'},{auth:false});
        must(reply.code===registration.code,'配对核验失败');
        writeFileSync(file,JSON.stringify(secured),{mode:0o600,flag:'wx'});
        emit({...registration,team:target.team,next:'请通过可信渠道向管理员核对配对码。'});
      }finally{wire.close();}
      return;
    }
    throw Error('missing input');
  }
  must(existsSync(file),'还没有独立 Agent 配对记录');
  const data=JSON.parse(readFileSync(file,'utf8'));
  if(mode==='status'){
    const {self,device,code,label}=data;emit({self,device,code,label,team:data.target.team});return;
  }
  const wire=new Wire(data.target,mode==='card'?'':winSecret(data.protected,false));
  try{
    if(mode==='card'){emit(await wire.call('/.well-known/agent-card.json',null,{auth:false}));return;}
    for await(const line of input()){
      let packet;
      try{
        must(Buffer.byteLength(line)<64512,'一次请求应小于 63 KiB');
        packet=JSON.parse(line);
        must(packet&&typeof packet==='object'&&!Array.isArray(packet),'需要单条 JSON-RPC 请求');
        emit(await wire.call('/a2a',packet,{timeout:60000}));
      }catch(e){
        emit({jsonrpc:'2.0',id:typeof packet?.id==='string'||Number.isSafeInteger(packet?.id)?packet.id:null,
          error:{code:e instanceof SyntaxError?-32700:-32000,message:e instanceof SyntaxError?'JSON 格式错误':errorText(e)}});
      }
    }
  }finally{wire.close();}
}
main().catch(e=>{emit({error:errorText(e)});process.exitCode=1;});
