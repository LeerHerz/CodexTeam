// Optional browser regression. Only isolated loopback profiles are used.
import {fixture,freshPort} from './network-fixture.mjs';
import {createRequire} from 'node:module';
import {join,resolve,dirname,basename} from 'node:path';
import {mkdirSync,writeFileSync,mkdtempDisposableSync,realpathSync,readFileSync} from 'node:fs';
import {png} from './asset-sample.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
const {chromium}=createRequire(import.meta.url)('playwright');
const dest=resolve(process.argv[2]||'../output/CodexTeam/verification-team');
mkdirSync(dest,{recursive:true});
const f=await fixture(),errors=[],report=[];
const artBase=realpathSync(process.cwd()),art=mkdtempDisposableSync(join(artBase,'ct-png-'));
let browser,current,studio,phase='launch';
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const click=async(p,name)=>{
  phase=name;current=p;await button(p,name).click();
  await p.waitForFunction(()=>!document.body.classList.contains('teamBusy'),null,{timeout:75000});
};
const nav=async(p,id)=>{phase='nav-'+id;current=p;await p.locator('[data-nav="'+id+'"]').click();};
const see=async(p,name)=>{current=p;phase=name;await button(p,name).waitFor({state:'visible'});};
async function submit(p,fields){
  const modal=p.locator('#teamDialog');
  for(const [name,value] of Object.entries(fields)){
    const input=modal.locator('[name="'+name+'"]');
    if(typeof value==='boolean')await input.setChecked(value);
    else if(await input.evaluate(e=>e.tagName)==='SELECT')await input.selectOption(value);
    else await input.fill(String(value));
  }
  await modal.locator('button[type="submit"]').click();
  await p.waitForFunction(()=>!document.getElementById('teamDialog').open||document.querySelector('.teamFormError:not([hidden])'),null,{timeout:65000});
  if(await modal.isVisible())throw Error('表单失败 '+(await modal.locator('.teamFormError').textContent()));
}
async function shot(p,label,width=1390){
  phase=label;current=p;
  await p.setViewportSize({width,height:width>900?960:840});
  await p.waitForTimeout(140);
  const measure=await p.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));
  await p.screenshot({path:join(dest,label+'.png'),fullPage:true,animations:'disabled'});
  report.push({label,...measure});
  assert(measure.scroll<=measure.width+1,label+' horizontal overflow');
}
async function page(d){
  const p=await browser.newPage({viewport:{width:1390,height:960},locale:'zh-CN'});
  p.setDefaultTimeout(15500);
  p.on('pageerror',err=>errors.push(err.message));
  p.on('dialog',dlg=>dlg.accept());
  await p.route('**/*',r=>new URL(r.request().url()).origin===d.url?r.continue():r.abort());
  const ticket=(await d.call({action:'ticket'})).ticket;
  await p.goto(d.url+'/#ticket='+ticket).catch(()=>{throw Error('Local page launch failed');});
  await see(p,'创建团队');
  return p;
}
try{
  browser=await chromium.launch({executablePath:process.env.CT_BROWSER||undefined,headless:true,
    args:['--disable-background-networking','--disable-sync','--no-first-run']});
  const [a,b,c]=await Promise.all(['alpha','bravo','charlie'].map(f.boot));
  const [alpha,bravo,charlie]=await Promise.all([a,b,c].map(page));
  await click(alpha,'创建团队');
  await submit(alpha,{team:'星河工作室',port:await freshPort(),host:'127.0.0.1',self:'alpha',label:'策划工作站'});
  await see(alpha,'邀请 Bravo');
  const link=await alpha.locator('input[aria-label="复制团队地址"]').inputValue();
  for(const [d,p,member,nick] of [[b,bravo,'Bravo','制作工作站'],[c,charlie,'Charlie','验收工作站']]){
    await click(alpha,'邀请 '+member);
    await click(p,'加入团队');
    await submit(p,{link,self:member.toLowerCase(),label:nick});
    const code=await p.locator('.pairCode').textContent();
    await alpha.getByText('与对方核对配对码 '+code,{exact:true}).waitFor();
    await click(alpha,'核对并允许');
    await click(p,'同步');
    await see(p,'配置本机授权');
    assert((await d.call()).team.connected);
    if(member==='Bravo'){
      const sub=join(f.path,'proof-ui');mkdirSync(sub);
      await click(p,'配置本机授权');
      await submit(p,{proofFolder:sub});
      assert.equal((await d.tool('team_status')).a2a.policy.buildEvidence,true);
      await click(p,'配置本机授权');
      await submit(p,{proofFolder:''});
      assert.equal((await d.tool('team_status')).a2a.policy.buildEvidence,false);
    }
    await nav(p,'team');
  }
  await nav(alpha,'team');
  await click(alpha,'新建任务');
  await shot(alpha,'10-new');
  await submit(alpha,{title:'确认每日签到的发放条件',criteria:'说明切日时间、重复请求与重启后的恢复方式。',worker:'bravo',reviewer:'charlie'});
  await click(bravo,'同步');
  await see(bravo,'提交交付物');
  await shot(bravo,'11-incoming');
  await click(bravo,'提交交付物');
  await submit(bravo,{summary:'提交签到方案',body:'UTC 零点切换。',evidence:'正文第一段。'});
  await click(charlie,'同步');
  await see(charlie,'驳回');
  await shot(charlie,'12-review');
  await click(charlie,'驳回');
  await submit(charlie,{summary:'补充去重与恢复',observed:'仅包含切日时间，缺少两个条件。',evidence:'核对交付版本及三项标准。'});
  await click(bravo,'同步');
  await click(bravo,'提交返工版本');
  await submit(bravo,{summary:'补齐恢复和去重',body:'UTC 零点切换。按成员与日期去重，重启后从已写入的发放记录恢复。',evidence:'文档覆盖三项条件。'});
  await click(charlie,'同步');
  await click(charlie,'复核通过');
  await submit(charlie,{summary:'三项均符合',observed:'已写明时间、去重键和恢复方式。',evidence:'独立逐项核对修订正文。',checked:true});
  await click(alpha,'同步');
  await alpha.getByText('本轮独立验收已通过。未合并或对外发布。',{exact:true}).waitFor();
  const t=(await a.call()).team.tasks[0];
  assert.equal(t.round,2);assert.equal(t.status,'passed');
  for(const width of [1440,1024,820,390,340])await shot(alpha,'13-complete-'+width,width);
  await alpha.setViewportSize({width:1320,height:940});
  await nav(alpha,'decisions');await shot(alpha,'14-inbox');
  await nav(alpha,'gallery');await shot(alpha,'15-gallery');
  await nav(alpha,'team');
  await click(alpha,'拆分需求');
  await shot(alpha,'16-plan');
  await alpha.locator('#teamDialog').getByRole('button',{name:'取消',exact:true}).click();
  for(let n=1;n<=12;n++)writeFileSync(join(art.path,'sample-'+String(n).padStart(2,'0')+'.png'),png(n));
  await nav(bravo,'gallery');await click(bravo,'整理本机素材');await submit(bravo,{path:art.path,archive:true});
  await click(bravo,'申请与授权');
  await nav(alpha,'gallery');await click(alpha,'申请预览');
  await submit(alpha,{owner:'bravo',query:'两种配色的样稿',purpose:'核对颜色、编号和版本'});
  await click(bravo,'同步');await click(bravo,'审批范围');await submit(bravo,{art7:true,art12:true});
  await click(alpha,'同步');await click(alpha,'比较并选稿');
  await alpha.locator('[name=range12]').waitFor();
  await alpha.waitForFunction(()=>[...document.querySelectorAll('.previewTile img')].filter(e=>e.naturalWidth===360).length===2);
  await shot(alpha,'18-compare');
  await submit(alpha,{range7:'脸型',range12:'服装',reason:'使用两种不同的配色。'});
  await see(alpha,'发起关联修改');
  await shot(alpha,'19-selected');
  await click(alpha,'申请与授权');await click(alpha,'申请原图');
  await submit(alpha,{purpose:'核对选中版本的规格',n7:true});
  await click(bravo,'同步');await click(bravo,'审批范围');await submit(bravo,{art7:true});
  await click(alpha,'同步');
  const download=alpha.waitForEvent('download');
  await click(alpha,'下载 #07');
  const original=await download;
  assert.equal(original.suggestedFilename(),'sample-07.png');
  assert(readFileSync(await original.path()).equals(png(7)));
  await bravo.getByRole('button',{name:'撤销授权',exact:true}).first().click();
  await bravo.getByText('已撤销',{exact:true}).waitFor();
  await click(alpha,'同步');await alpha.getByText('已撤销',{exact:true}).waitFor();
  await click(bravo,'审计日志');await shot(bravo,'20-audit');
  studio=await f.boot('studio');
  const lab=await page(studio);
  await click(lab,'运行三端自检');
  await lab.getByText('自检已通过',{exact:true}).waitFor();
  await click(lab,'本机三端联调');
  await see(lab,'打开 Alpha');
  await click(lab,'自动跑一单');
  await lab.getByText(/示例已通过。首轮重启/).waitFor({timeout:40000});
  const sample=(await studio.call()).team.studio.sample;
  assert.deepEqual(sample.timeline.map(e=>e.type),['create','done','fail','done','pass']);
  assert.equal(sample.timeline.at(-1).observed,'[1,0,0,1,1]');
  await shot(lab,'17-studio');
  await shot(lab,'17-studio-390',390);
  await lab.setViewportSize({width:1390,height:940});
  await click(lab,'停止联调服务');
  await delay(750);
  await click(lab,'本机三端联调');
  await see(lab,'打开 Charlie');
  await click(lab,'停止联调服务');
  await delay(750);
  studio=null;
  assert.deepEqual(errors,[]);
  const result={browser:browser.version(),report,task:t.id,round:t.round,status:t.status,studioRestart:true,proofOptInAndRevoke:true,sample,
    assets:{selected:[7,12],original:7,checksumMatches:true,revoked:true},errors};
  writeFileSync(join(dest,'team-ui.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
}catch(e){
  console.error('UI phase',phase,'errors',errors.slice(0,3));
  if(current) {
    await current.screenshot({path:join(dest,'check-interrupted.png'),fullPage:true,mask:[current.locator('input.copyLink,.pairCode,.teamField [name=link]')]}).catch(()=>{});
    const toast=await current.locator('#toast:visible').first().textContent({timeout:500}).catch(()=>'');
    if(toast)console.error(toast.slice(0,180));
  }
  throw e;
}finally{
  await browser?.close();
  if(studio){await studio.act('studio',{mode:'stop'}).catch(()=>{});await delay(600);}
  await f.close();
  assert.equal(dirname(realpathSync(art.path)),artBase);assert.match(basename(art.path),/^ct-png-\w{6}$/);art.remove();
}
