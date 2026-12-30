// Optional, explicitly invoked check of a trusted local Web Mobile export.
// The web server binds loopback and the browser has a fresh ephemeral context.
// Never forward a project URL to an external browser service.
const {chromium}=require('playwright');
const {join,resolve,extname,relative,isAbsolute,sep}=require('node:path');
const {createServer}=require('node:http');
const {readFileSync,writeFileSync,mkdirSync,realpathSync,statSync,createReadStream}=require('node:fs');
const {createHash}=require('node:crypto');
const {once}=require('node:events');
const digest=b=>createHash('sha256').update(b).digest('hex');
const formats={'.html':'text/html','.js':'application/javascript','.mjs':'application/javascript','.css':'text/css',
  '.json':'application/json','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.svg':'image/svg+xml',
  '.ttf':'font/ttf','.woff':'font/woff','.woff2':'font/woff2','.mp3':'audio/mpeg','.wav':'audio/wav','.wasm':'application/wasm'};
async function run(){
 const [dir,out,tag='check',raw='{}']=process.argv.slice(2);
 if(!dir||!out||!/^[a-z0-9_-]+$/i.test(tag))throw Error('Provide build directory, output directory and simple label');
 const options=JSON.parse(raw);
 const root=realpathSync(resolve(dir)),dest=resolve(out);
 const inside=p=>{const r=relative(root,p);return !isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+sep);};
 if(inside(dest)||!statSync(join(root,'index.html')).isFile())throw Error('Select exported root and a separate output directory');
 mkdirSync(dest,{recursive:true});
 const missing=new Set(),problems=new Set(),blocked=new Set();
 const server=createServer((req,res)=>{
   try{
     if(req.method!=='GET'||req.headers.host!==server.address().address+':'+server.address().port)throw Error();
     const path=decodeURIComponent(new URL(req.url,'http://127.0.0.1').pathname);
     const file=realpathSync(join(root,path==='/'?'index.html':path.slice(1)));
     if(!inside(file)||!statSync(file).isFile())throw Error();
     res.writeHead(200,{'Content-Type':formats[extname(file)]||'application/octet-stream','Cache-Control':'no-store','Access-Control-Allow-Origin':origin});
     createReadStream(file).on('error',()=>res.destroy()).pipe(res);
   }catch{
     res.writeHead(404);res.end();
     const name=req.url.split('?')[0];if(name!=='/favicon.ico')missing.add(name.slice(0,125));
   }
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const origin='http://127.0.0.1:'+server.address().port;
 const report={tag,entry:digest(readFileSync(join(root,'index.html'))),platform:'web-mobile',steps:[]};
 let browser;
 try{
   browser=await chromium.launch({executablePath:process.env.CT_BROWSER||undefined,headless:true,
     args:['--disable-background-networking','--disable-sync','--no-first-run','--mute-audio','--enable-unsafe-swiftshader','--use-angle=swiftshader']});
   report.browser=browser.version();
   const page=await browser.newPage({viewport:{width:options.width||390,height:options.height||844},isMobile:true,hasTouch:true,locale:'zh-CN',serviceWorkers:'block'});
   await page.route('**/*',route=>{
     const url=new URL(route.request().url());
     if(url.origin===origin||['data:','blob:'].includes(url.protocol))return route.continue();
     blocked.add(url.protocol);return route.abort();
   });
   const add=text=>{
     const value=text.replaceAll(origin,'<app>').split('\n')[0].slice(0,180);
     if(!/token|password|bearer|auth|secret|cookie|https?:|account|api.key|[a-z]:\\/i.test(value)&&problems.size<20)problems.add(value);
   };
   page.on('pageerror',err=>add(err.message));
   page.on('console',m=>{if(['error','warning'].includes(m.type())&&!/WebGL.*stall|GL Driver|Canvas2D|Allow attribute|willReadFrequently/i.test(m.text()))add(m.text());});
   await page.goto(origin+'/',{waitUntil:'domcontentloaded',timeout:30000});
   await page.waitForSelector('canvas',{state:'visible',timeout:18000});
   let capture;
   if(options.record===true){
     capture=await page.evaluateHandle(()=>{
       const canvas=document.querySelector('canvas');
       const stream=canvas.captureStream(24);
       if(stream.getAudioTracks().length||stream.getVideoTracks().length!==1)throw Error('Expect exactly one video track');
       const recorder=new MediaRecorder(stream,{mimeType:'video/webm;codecs=vp8',videoBitsPerSecond:1450000});
       const chunks=[];
       const stopped=new Promise((resolve,reject)=>{
         recorder.ondataavailable=ev=>{if(ev.data.size)chunks.push(ev.data);};
         recorder.onerror=()=>reject(Error('WebM recording failed'));
         recorder.onstop=()=>resolve(new Blob(chunks,{type:'video/webm'}));
       });
       const start=performance.now();
       recorder.start(500);
       return {stop:async()=>{
         recorder.stop();
         const blob=await stopped;
         for(const t of stream.getTracks())t.stop();
         if(blob.size<4096||blob.size>64*1024*1024)throw Error('WebM size is out of range');
         const reader=new FileReader();
         const b64=await new Promise((resolve,reject)=>{
           reader.onerror=()=>reject(Error('WebM capture failed'));
           reader.onload=()=>resolve(reader.result.split(',')[1]);reader.readAsDataURL(blob);
         });
         return {b64,milliseconds:Math.round(performance.now()-start)};
       }};
     });
   }
   const steps=options.steps||[{wait:7500}];
   for(const [index,step] of steps.entries()){
     if(step.tap)await page.touchscreen.tap(...step.tap);
     if(step.drag) {
       const [x,y,a,b]=step.drag;
       const session=await page.context().newCDPSession(page);
       const move=(type,x,y)=>session.send('Input.dispatchTouchEvent',{type,touchPoints:type==='touchEnd'?[]:[{x,y}]});
       await move('touchStart',x,y);
       for(let i=1;i<=12;i++) {await move('touchMove',x+(a-x)*i/12,y+(b-y)*i/12);await page.waitForTimeout(22);}
       await move('touchEnd',a,b);await session.detach();
     }
     if(step.reload)await page.reload();
     await page.waitForTimeout(step.wait??2000);
     const scene=await page.evaluate(()=>{
       const canvas=document.querySelector('canvas');
       const scene=globalThis.cc?.director?.getScene?.()||globalThis.cclegacy?.director?.getScene?.();
       const names=[];
       function walk(node){
         if(!node?.activeInHierarchy||names.length>400)return;
         if(/view|home|puzzle|loading|board|dialog|level|guide|button|stage/i.test(node.name)&&!names.includes(node.name))names.push(node.name);
         for(const child of node.children)walk(child);
       }
       walk(scene);
       return {width:canvas?.width,height:canvas?.height,scene:scene?.name||'',nodes:names.slice(0,48)};
     });
     const file=tag+'-'+(index+1)+'.png';
     const png=await page.screenshot({path:join(dest,file),timeout:20000});
     report.steps.push({step,scene,file,sha256:digest(png)});
   }
   if(capture){
     const {b64,milliseconds}=await capture.evaluate(r=>r.stop());
     const raw=Buffer.from(b64,'base64'),file=tag+'.webm';
     if(raw.readUInt32BE(0)!==0x1a45dfa3)throw Error('Not a WebM stream');
     writeFileSync(join(dest,file),raw);
     report.video={file,milliseconds,sha256:digest(raw),bytes:raw.length,audio:false,source:'game canvas'};
   }
   report.missing=[...missing].slice(0,30);report.blockedProtocols=[...blocked];report.observations=[...problems];
   writeFileSync(join(dest,tag+'.json'),JSON.stringify(report,null,2));
   console.log(JSON.stringify(report));
 }finally{await browser?.close();server.closeAllConnections();server.close();}
}
run().catch(e=>{console.error('Local preview stopped',e.name,String(e.message).split('\n')[0].replace(/[a-z]:\\\S+/ig,'<local>').slice(0,140));process.exitCode=1;});
