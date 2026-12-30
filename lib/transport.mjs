// Only unauthenticated TLS handshakes are used to fetch a public certificate.
// No HTTP request (even enrollment) leaves the client until the pinned leaf,
// its validity and the advertised IP have been checked.
import {createHash, X509Certificate} from 'node:crypto';
import {connect, checkServerIdentity} from 'node:tls';
import {request, Agent} from 'node:https';
import {networkInterfaces} from 'node:os';
import {isIPv4} from 'node:net';
import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {opaque, winSecret} from './store.mjs';
import {requireState as must} from './board.mjs';

export const sum=data=>createHash('sha256').update(data).digest('hex');
export const hex64=v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
export const teamId=v=>typeof v==='string' && /^[\p{L}\d_-]{1,36}$/u.test(v);
export const addresses=()=>[...new Set(['127.0.0.1',...Object.values(networkInterfaces()).flat()
  .filter(n=>n.family==='IPv4'&&!n.internal&&!n.address.startsWith('169.254.')).map(n=>n.address)])];
export const validPort=n=>Number.isSafeInteger(n)&&n>=1024&&n<=65535;
export const pairingId=(self,device,hash)=>sum([self,device,hash].join('/')).slice(0,12).toUpperCase();
export const endpoint=d=>'https://'+d.host+':'+d.port;
export const link=d=>endpoint(d)+'/#ct2/'+encodeURIComponent(d.team)+'/'+d.pin;
export function parseLink(value) {
  const pattern=/^https:\/\/(\d{1,3}(?:\.\d{1,3}){3}):(\d{4,5})\/#ct2\/([^/?#]{1,500})\/([a-f0-9]{64})$/;
  const m=typeof value==='string'&&value.trim().match(pattern);
  must(m && isIPv4(m[1]) && validPort(+m[2]),'请粘贴主机显示的完整团队地址');
  let team;try{team=decodeURIComponent(m[3]);}catch{}
  must(teamId(team),'团队地址缺少有效的项目名称');
  return {host:m[1],port:+m[2],team,pin:m[4]};
}
const certScript=String.raw`
$ErrorActionPreference='Stop'
$pass=[Console]::In.ReadLine()
$addr=[Net.IPAddress]::Parse([Console]::In.ReadLine())
$rsa=[Security.Cryptography.RSA]::Create(2048)
try{
 $req=[Security.Cryptography.X509Certificates.CertificateRequest]::new(
   "CN=Codex Team Hub",$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
 $san=[Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
 $san.AddIpAddress($addr)
 $req.CertificateExtensions.Add($san.Build())
 $req.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false,$false,0,$true))
 $eku=[Security.Cryptography.OidCollection]::new()
 [void]$eku.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.1'))
 $req.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($eku,$false))
 $cert=$req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-10),[DateTimeOffset]::UtcNow.AddYears(2))
 try{
   [Console]::WriteLine([Convert]::ToBase64String($cert.RawData))
   [Console]::WriteLine([Convert]::ToBase64String($cert.Export([Security.Cryptography.X509Certificates.X509ContentType]::Pfx,$pass)))
 }finally{$cert.Dispose()}
}finally{$rsa.Dispose()}`;
export function windowsHelper(script,stdin,{timeout=30000,max=1048576}={}) {
  const exe=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  return new Promise((resolve,reject)=>{
    const child=spawn(exe,['-NonInteractive','-NoProfile','-Command',script],{
      windowsHide:true,stdio:['pipe','pipe','ignore'],timeout
    });
    let text='';
    child.stdout.setEncoding('utf8').on('data',s=>{text+=s;if(text.length>max)child.kill();});
    child.once('error',()=>reject(Error('无法启动 Windows 本机组件')));
    child.once('close',code=>code===0&&text.length<=max?resolve(text):reject(Error('Windows 本机组件处理失败，请核对文件格式和系统环境')));
    child.stdin.on('error',()=>{});
    child.stdin.end(stdin);
  });
}
export async function identity(host) {
  must(addresses().includes(host),'请选择这台电脑的 IPv4 地址');
  const passphrase=opaque();
  const data=await windowsHelper(certScript,passphrase+'\n'+host+'\n');
  const [der,pfx]=data.trim().split(/\r?\n/);
  const cert=new X509Certificate(Buffer.from(der,'base64'));
  must(cert.checkIP(host)===host && pfx,'生成的服务证书不匹配');
  return {pin:sum(cert.raw),validTo:cert.validTo,protected:winSecret(JSON.stringify({passphrase,pfx}),true)};
}
export function serverKeys(profile) {
  const {pfx,passphrase}=JSON.parse(winSecret(profile.protected,false));
  return {minVersion:'TLSv1.2',pfx:Buffer.from(pfx,'base64'),passphrase};
}
function fetchPin(d) {
  return new Promise((resolve,reject)=>{
    const s=connect({host:d.host,port:d.port,minVersion:'TLSv1.2',rejectUnauthorized:false});
    s.setTimeout(4500,()=>s.destroy(Error('连接超时')));
    s.on('error',()=>reject(Error('无法连接团队主机，请检查地址和网络')));
    s.once('secureConnect',()=>{
      try{
        const raw=s.getPeerCertificate().raw;
        must(raw && sum(raw)===d.pin,'主机证书与团队地址不符，已停止连接');
        const c=new X509Certificate(raw);
        must(c.checkIP(d.host)===d.host && Date.parse(c.validFrom)<=Date.now() && Date.parse(c.validTo)>Date.now(),
          '主机证书已过期或与地址不符');
        resolve(c.toString());
      }catch(e){reject(e);}finally{s.destroy();}
    });
    s.once('close',()=>reject(Error('主机未完成身份校验')));
  });
}
export class Wire {
  #secret;
  #agent;
  #connecting;
  constructor(descriptor,secret) {
    this.target=parseLink(link(descriptor));
    this.#secret=secret;
  }
  async open() {
    if(this.#agent)return this.#agent;
    if(!this.#connecting)this.#connecting=fetchPin(this.target).then(ca=>{
      const d=this.target;
      return this.#agent=new Agent({ca,keepAlive:true,maxSockets:10,minVersion:'TLSv1.2',rejectUnauthorized:true,
        checkServerIdentity:(host,cert)=>sum(cert.raw)===d.pin?checkServerIdentity(host,cert):Error('服务身份不符')});
    }).finally(()=>this.#connecting=null);
    return this.#connecting;
  }
  close(){this.#agent?.destroy();this.#agent=null;}
  async call(path,data,{timeout=9000,auth=true,limit=24*1024*1024,version='1.0'}={}) {
    const {host,port}=this.target;
    const agent=await this.open();
    const body=data==null?null:Buffer.from(JSON.stringify(data));
    const headers={'A2A-Version':version,Accept:'application/json'};
    if(auth){must(hex64(this.#secret),'设备尚未配对');headers.Authorization='Bearer '+this.#secret;}
    if(body)Object.assign(headers,{'Content-Type':'application/json','Content-Length':body.length});
    return new Promise((resolve,reject)=>{
      const req=request({host,port,path,method:body?'POST':'GET',agent,headers,signal:AbortSignal.timeout(timeout)},res=>{
        let size=0;const bufs=[];
        res.on('data',data=>{size+=data.length;if(size>limit)res.destroy(Error('响应过大'));else bufs.push(data);});
        res.on('error',()=>reject(Error('团队传输中断')));
        res.on('end',()=>{
          let value;
          try{value=JSON.parse(Buffer.concat(bufs).toString('utf8'));}catch{return reject(Error('团队主机返回无效数据'));}
          if(res.statusCode===200)return resolve(value);
          const code=res.statusCode===401||res.statusCode===403?'DENIED':res.statusCode>=500?'RETRY':'CONFLICT';
          reject(Object.assign(Error(typeof value?.error==='string'?value.error.slice(0,250):'团队请求被拒绝'),{code}));
        });
      });
      req.on('error',()=>reject(Error('未能确认团队主机回执，请稍后同步')));
      req.end(body);
    });
  }
}
