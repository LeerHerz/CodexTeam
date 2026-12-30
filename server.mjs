import {createServer} from 'node:http';
import {readFileSync,writeFileSync,unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {timingSafeEqual} from 'node:crypto';
import {Store,opaque,sanitize} from './lib/store.mjs';
import {Service} from './lib/service.mjs';
import {dir,port,base,root,session,openWindow,request} from './lib/local.mjs';

if(process.argv.includes('--open')){
  await openWindow();
}else if(process.argv.includes('--stop')){
  await request({action:'stop'});
}else{
  const secret=opaque();
  const tickets=new Map();
  let app,timer,closing=false;
  async function close(){
    if(closing)return;closing=true;
    clearInterval(timer);server.close();
    try{await app?.close()}finally{
      try{if(JSON.parse(readFileSync(session)).token===secret)unlinkSync(session)}catch{}
      process.exit(0);
    }
  }
  const statics={'/':['index.html','text/html'],'/style.css':['style.css','text/css'],'/app.js':['app.js','text/javascript'],'/roster.js':['roster.js','text/javascript']};
  statics['/relay.js']=['relay.js','text/javascript'];
  statics['/relay.css']=['relay.css','text/css'];
  for(const name of ['team','team-dialog','team-vault','team-images'])statics['/'+name+'.js']=[name+'.js','text/javascript'];
  statics['/team.css']=['team.css','text/css'];
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'");
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    const json=(status,body)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(body))};
    try{
      if(req.headers.host!==new URL(base).host||req.headers.origin&&req.headers.origin!==base||req.headers['sec-fetch-site']==='cross-site'&&req.url!=='/')return json(403,{error:'仅接受本机同源请求'});
      if(req.method==='GET'&&Object.hasOwn(statics,req.url)){
        const [file,type]=statics[req.url],data=readFileSync(join(root,'web',file));
        res.writeHead(200,{'Content-Type':type+'; charset=utf-8'});res.end(data);return;
      }
      if(req.method==='POST'&&req.url==='/api/redeem'){
        const key=req.headers.authorization;
        const expiry=tickets.get(key);
        tickets.delete(key);
        if(!expiry||expiry<Date.now())return json(401,{error:'启动链接已使用或已过期，请重新运行 CodexTeam.exe'});
        return json(200,{token:secret});
      }
      const a=Buffer.from(req.headers.authorization||''),b=Buffer.from('Bearer '+secret);
      if(a.length!==b.length||!timingSafeEqual(a,b))return json(401,{error:'会话已过期，请重新运行「启动控制台」'});
      if(!app||closing)return json(503,{error:'本机服务尚未就绪'});
      if(req.method==='GET'&&req.url==='/api/state')return json(200,app.state());
      if(req.method!=='POST'||req.url!=='/api/action')return json(404,{error:'未知请求'});
      if(!/^application\/json\b/i.test(req.headers['content-type']||''))return json(415,{error:'请使用 JSON'});
      let size=0;const bufs=[];
      // 6 MiB of screenshots become 8 MiB as base64. Only authenticated
      // creation / revision accepts this envelope; other requests stay small.
      for await(const buf of req){size+=buf.length;if(size>9*1024*1024)return json(413,{error:'详情图片合计不能超过 6 MiB'});bufs.push(buf)}
      const x=JSON.parse(Buffer.concat(bufs).toString('utf8'));
      if(size>131072&&!(x.action==='team'&&['create','revise'].includes(x.op)&&Array.isArray(x.images)))return json(413,{error:'内容过长'});
      if(size>32768&&x.action!=='team')return json(413,{error:'内容过长'});
      if(x.action==='ticket'){
        for(const [k,v] of tickets)if(v<Date.now())tickets.delete(k);
        const ticket=opaque();tickets.set('Bearer '+ticket,Date.now()+90000);
        return json(200,{ticket});
      }
      if(x.action==='stop'){json(200,{ok:true});setTimeout(close,180);return}
      json(200,await app.act(x));
    }catch(e){if(!res.headersSent)json(400,{error:e instanceof SyntaxError?'JSON 格式无效':sanitize(e.message).slice(0,500)})}
  });
  server.on('error',e=>{console.error('Codex Team: '+e.code);process.exit(1)});
  server.listen(port,'127.0.0.1',()=>{
    const db=new Store(dir);app=new Service(db);
    writeFileSync(session,JSON.stringify({token:secret,pid:process.pid,port}),{mode:0o600});
    timer=setInterval(()=>app.pump(),650);
    console.log('Codex Team '+base+' (loopback only)');
    if(app.config.live)void app.probe();
  });
  process.once('SIGINT',close);process.once('SIGTERM',close);
}
