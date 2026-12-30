// Optional UI regression using an isolated loopback team and synthetic PNGs.
// The paste event is dispatched inside the test tab. No system clipboard access.
import {createRequire} from 'node:module';
import {mkdirSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {fixture} from './network-fixture.mjs';
import {png} from './asset-sample.mjs';

const {chromium}=createRequire(import.meta.url)('playwright');
const dest=resolve(process.argv[2]||'../output/CodexTeam/verification-details');
mkdirSync(dest,{recursive:true});
const f=await fixture(),shots=[],errors=[];
let browser,current,phase='launch';
const modal=p=>p.locator('#teamDialog');
const text=p=>modal(p).locator('textarea[name=criteria]');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const mask=p=>[p.locator('input.copyLink,.pairCode,.teamField [name=link]')];
const ready=p=>p.waitForFunction(()=>!document.body.classList.contains('teamBusy'));
const clean=s=>String(s).replace(/https?:\/\/[^\s]+|(?:ticket|token)=[^\s]+/gi,'[local]').slice(0,320);
async function page(device){
  const p=await browser.newPage({viewport:{width:1280,height:940},locale:'zh-CN',serviceWorkers:'block'});
  p.setDefaultTimeout(20000);
  p.on('pageerror',e=>errors.push(clean(e.message)));
  p.on('dialog',dlg=>dlg.accept());
  await p.route('**/*',route=>new URL(route.request().url()).origin===device.url?route.continue():route.abort());
  const {ticket}=await device.call({action:'ticket'});
  await p.goto(device.url+'/#ticket='+ticket).catch(()=>{throw Error('Local page launch failed');});
  await button(p,'新建任务').waitFor();
  return p;
}
async function shot(p,label,width){
  current=p;phase=label;
  await p.setViewportSize({width,height:width===640?800:width===320?740:940});
  const layout=await p.evaluate(async()=>{
    await document.fonts.ready;
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    const active=document.querySelector('dialog.detailViewer[open]')||document.querySelector('#teamDialog[open]')||document.querySelector('.teamDetail');
    return {width:innerWidth,scroll:document.documentElement.scrollWidth,
      overflow:active?Math.max(0,active.scrollWidth-active.clientWidth):0};
  });
  await p.screenshot({path:join(dest,label+'.png'),animations:'disabled',mask:mask(p)});
  shots.push({label,...layout});
  assert(layout.scroll<=width+1&&layout.overflow<=1,label+' horizontal overflow');
}
async function compose(p,title){
  current=p;phase='new task';
  await button(p,'新建任务').click();
  await text(p).waitFor();
  assert((await modal(p).innerText()).includes('详情描述'));
  assert.equal(await text(p).evaluate(el=>el.required),false);
  await modal(p).locator('[name=title]').fill(title);
  await modal(p).locator('[name=worker]').selectOption('bravo');
  await modal(p).locator('[name=reviewer]').selectOption('charlie');
}
async function paste(p,n,count){
  current=p;phase='paste '+n;
  await text(p).focus();
  const intercepted=await text(p).evaluate((target,encoded)=>{
    const bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
    const dt=new DataTransfer();
    dt.items.add(new File([bytes],'screenshot.png',{type:'image/png'}));
    const event=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});
    target.dispatchEvent(event);
    return event.defaultPrevented;
  },png(n).toString('base64'));
  assert(intercepted,'Image paste should suppress the default clipboard operation');
  await button(modal(p),'移除图片 '+count).waitFor();
}
async function preview(p,scope,sample,label){
  current=p;phase='preview '+label;
  await button(scope,'查看图片 1').click();
  const viewer=p.locator('dialog.detailViewer[open]');
  const img=viewer.locator('img[src]');
  await img.waitFor();
  const dimensions=await img.evaluate(async el=>{await el.decode();return [el.naturalWidth,el.naturalHeight];});
  assert.deepEqual(dimensions,[500+sample,128]);
  await shot(p,label,1280);
  await button(viewer,'关闭图片').click();
  await viewer.waitFor({state:'hidden'});
  await ready(p);
}
async function submit(p){
  current=p;phase='save task';
  await modal(p).locator('button[type=submit]').click();
  await p.waitForFunction(()=>!document.getElementById('teamDialog').open||document.querySelector('#teamDialog .teamFormError:not([hidden])'));
  if(await modal(p).isVisible())throw Error('表单失败 '+await modal(p).locator('.teamFormError').innerText());
  await ready(p);
}
async function select(p,title){
  current=p;phase='select '+title;
  await button(p,'同步').click();
  await ready(p);
  await p.locator('.teamList .teamTask').filter({hasText:title}).click();
  await p.locator('.teamDetail h2').filter({hasText:title}).waitFor();
}
const task=async(device,title)=>{
  const t=(await device.refresh()).tasks.find(x=>x.title===title);
  assert(t,'missing task '+title);
  return t;
};
try{
  browser=await chromium.launch({executablePath:process.env.CT_BROWSER||undefined,headless:true,
    args:['--disable-background-networking','--disable-sync','--no-first-run']});
  const {a,b,c}=await f.startTeam();
  const [alpha,bravo]=await Promise.all([page(a),page(b)]);
  const mixed='检查新手引导的虚线框和手指动画',body='核对引导框的位置。\n请按截图检查手指动画。';
  await compose(alpha,mixed);
  await text(alpha).fill(body);
  await paste(alpha,1,1);
  await paste(alpha,2,2);
  await preview(alpha,modal(alpha),1,'01-draft-preview');
  for(const w of [320,640,1280])await shot(alpha,'02-compose-'+w,w);
  assert.equal(await text(alpha).inputValue(),body);
  await button(modal(alpha),'移除图片 1').click();
  await button(modal(alpha),'移除图片 2').waitFor({state:'detached'});
  await submit(alpha);
  const first=await task(b,mixed);
  assert.equal(first.criteria,body);
  assert.equal(first.images.length,1);
  assert.equal(first.images[0].width,502);
  assert.equal(first.images[0].data,undefined);
  await select(bravo,mixed);
  const detail=bravo.locator('.criteriaSection');
  assert((await detail.textContent()).includes('请按截图检查手指动画。'));
  await preview(bravo,detail,2,'03-worker-preview');
  for(const w of [1280,640,320]){
    await bravo.setViewportSize({width:w,height:w===320?740:w===640?800:940});
    await detail.scrollIntoViewIfNeeded();
    await shot(bravo,'04-worker-'+w,w);
  }
  await bravo.setViewportSize({width:1280,height:940});
  await select(alpha,mixed);
  await button(alpha,'修订').click();
  await button(modal(alpha),'移除图片 1').waitFor();
  await text(alpha).fill('复查更新后的动画速度');
  await submit(alpha);
  const second=await task(c,mixed);
  assert.equal(second.revision,2);
  assert.equal(second.images[0].digest,first.images[0].digest);
  await button(alpha,'修订').click();
  await button(modal(alpha),'移除图片 1').click();
  await submit(alpha);
  const third=await task(b,mixed);
  assert.equal(third.revision,3);
  assert.equal(third.images?.length||0,0);
  assert.equal(third.revisions[0].images[0].digest,first.images[0].digest);
  await select(bravo,mixed);
  assert.equal(await detail.locator('.detailThumb').count(),0);
  await button(bravo,'修订与尝试').click();
  const old=bravo.locator('.teamDetail .teamEntry').filter({hasText:'修订 1'}).first();
  await preview(bravo,old,2,'05-history');

  const imageOnly='只附截图的核对任务',empty='只有标题的任务';
  await compose(alpha,imageOnly);
  await paste(alpha,3,1);
  assert.equal(await text(alpha).inputValue(),'');
  await submit(alpha);
  const imageTask=await task(c,imageOnly);
  assert.equal(imageTask.criteria,'');assert.equal(imageTask.images.length,1);
  await select(bravo,imageOnly);
  await preview(bravo,detail,3,'06-image-only');
  await compose(alpha,empty);
  await shot(alpha,'07-optional',640);
  await submit(alpha);
  const emptyTask=await task(b,empty);
  assert.equal(emptyTask.criteria,'');assert.equal(emptyTask.images?.length||0,0);
  await select(bravo,empty);
  assert.equal(await bravo.locator('.teamDetail .detailThumb').count(),0);
  await shot(bravo,'08-title-only',1280);
  assert.deepEqual(errors,[]);
  const result={browser:browser.version(),shots,errors,mixed:true,imageOnly:true,titleOnly:true,revision:third.revision,
    workerPreview:true,historyPreview:true,clipboard:'synthetic ClipboardEvent, no system clipboard access'};
  writeFileSync(join(dest,'details-ui.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
}catch(e){
  if(current)await current.screenshot({path:join(dest,'details-interrupted.png'),mask:mask(current)}).catch(()=>{});
  console.error('Details UI failure:',phase,clean(e.message),errors.slice(0,3));
  process.exitCode=1;
}finally{
  await browser?.close();
  await f.close();
}
