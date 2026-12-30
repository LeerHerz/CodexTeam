import {dialogs,types,priority} from './team-dialog.js';
import {vaultPage} from './team-vault.js';
import {detailImages} from './team-images.js';

const phases={queued:'已排队',working:'执行中',reviewing:'验收中',question:'待答复',blocked:'受阻',paused:'已暂停',
  cancelled:'已取消',passed:'已通过',draft:'未派发'};
const events={create:'提出需求',revise:'修订',reply:'答复',claim:'领取',done:'交付',pass:'验收通过',fail:'驳回',
  blocked:'受阻',question:'请求澄清',pause:'暂停',resume:'恢复',retry:'重试',expired:'执行权过期',
  limit:'等待主人决定',invalid:'证据不足',cancel:'取消',invalidate:'输入已变更',note:'留言'};
const noticeNames={approve:'待批准',reply:'待答复',deliver:'待交付',review:'待验收',note:'新留言',asset:'素材申请',
  selection:'选稿',blocked:'需处理',sync:'待同步',complete:'已交付'};
const pages=['team','network','gallery','decisions'];
const finish=t=>['cancelled','passed'].includes(t.status);
export function createTeamView({$,elem:e,icon,pill,avatar,botName:bot,dateText,api,refresh,navigate,toast,ids}) {
  const panel=$('team'),header=$('teamHeader');
  let team,current,selected,tab='proof',filter='all',search='',key='',working=false;
  function group(cls,...children){
    const node=e('div',cls);node.append(...children.filter(Boolean));return node;
  }
  function btn(label,run,cls='',glyph) {
    const node=e('button',cls);node.type='button';
    if(glyph)node.append(icon(glyph));node.append(label);
    node.onclick=async ev=>{
      ev.preventDefault();
      if(node.disabled)return;
      try{await run(ev);}
      catch(err){toast(err.message||'操作失败，请重试',true);}
    };
    return node;
  }
  async function call(op,fields={},quiet=false) {
    // Visible thumbnails are independent reads, never lock the task form.
    if(op==='detailImage')return (await api({...fields,action:'team',op})).result;
    if(working)throw Error('上一项操作正在处理，请稍候。');
    working=true;
    const spinner=$('teamBusy');
    if(spinner){spinner.textContent=op==='studio'?'正在连接三端…':'正在处理…';spinner.hidden=false;}
    document.body.classList.add('teamBusy');
    try{
      const data=(await api({...fields,action:'team',op})).result;
      if(!quiet) {
        key='';await refresh();
        if(data?.status==='pending')toast('操作已保存在本机，等待同步。');
      }
      return data;
    }finally{
      document.body.classList.remove('teamBusy');working=false;
      if($('teamBusy'))$('teamBusy').hidden=true;
    }
  }
  function title(text,sub,...buttons) {
    return group('pageTitle',group('teamHeading',e('h1','',text),e('p','',sub)),buttons.length?group('teamButtons',...buttons):null);
  }
  const muted=text=>e('p','teamHint',text);
  const surface=(...nodes)=>group('surface teamPanel',...nodes);
  const bar=(...nodes)=>group('teamButtons',...nodes);
  const row=(...nodes)=>group('teamRow',...nodes);
  const step=(num,heading,detail)=>group('teamStep',e('b','',String(num).padStart(2,'0')),group('',e('strong','',heading),muted(detail)));
  const state=()=>team;
  const redraw=()=>{key='';render(team,current);};
  const go=to=>{key='';navigate(to);};
  const focus=id=>{selected=id;tab='proof';filter='all';search='';go('team');};
  const ui={$,e,group,btn,bot,ids,call,state,go,focus,toast,pill,dateText,redraw,icon,muted,surface,row,bar,title,refresh,avatar};
  const forms=dialogs(ui);
  const vault=vaultPage(ui,forms);
  const notice=(text,emphasis='')=>e('div','teamNotice '+emphasis,text);
  function transfer(v,label='复制团队地址'){
    const node=e('input','copyLink');node.value=v;node.readOnly=true;node.setAttribute('aria-label',label);
    node.onclick=()=>node.select();
    return group('teamCopy',node,btn(label,async()=>{
      try{await navigator.clipboard.writeText(v);toast('已复制');}
      catch{node.focus();node.select();if(!document.execCommand('copy'))toast('地址已选中，请按 Ctrl+C。');else toast('已复制');}
    },'','copy'));
  }
  function connectBox() {
    const options=group('teamOptions');
    const card=(glyph,name,copy,label,open,action)=>{
      const b=btn(label,open,action?'primary':'','');
      options.append(surface(group('teamOptionIcon',icon(glyph)),e('h2','',name),muted(copy),b));
    };
    if(!team.host.configured)card('route','我要组队','选择一台常在线电脑保存任务。可以由当前电脑兼任团队主机。','创建团队',forms.host,true);
    else card('route','我管理主机','查看团队地址、开放配对，核对接入的成员和设备。','管理主机',()=>go('network'),true);
    card('link','我有团队地址','向管理员申请一个席位，核对设备配对码后加入。','加入团队',forms.join);
    card('cpu','先在这台电脑试用','打开三个独立客户端，手动体验真实交接。不会调用模型。','本机三端联调',
      async()=>{await call('studio',{mode:'prepare'});redraw();});
    return options;
  }
  function studioPanel() {
    const studio=team.studio;
    const run=btn('运行三端自检',async()=>{
      const outcome=await call('studio',{mode:'verify'});
      if(outcome.status==='passed')toast('三端接力通过，已收到两轮交付记录。');
    },'','play');
    const sample=studio?.sample;
    const start=btn('自动跑一单',async()=>{
      await call('studio',{mode:'sample'});
      toast('已派给本机联调团队。可以在这里看进度，或打开各端查看原始记录。');
    },'primary','play');
    start.disabled=!!sample&&!sample.finished;
    const box=surface(row(group('',e('h2','','三端自动接力'),muted('三个独立客户端通过 A2A 提交签到规则、实测、返工和复验。只使用内置示例，不调用模型。')),start));
    if(sample){
      const progress=group('sampleSteps');
      const milestones=[['create','Alpha 派单'],['done','Bravo 交付'],['fail','Charlie 驳回'],['done','Bravo 返工'],['pass','Charlie 通过']];
      milestones.forEach(([key,name],i)=>{
        const event=sample.timeline[i],match=event?.type===key;
        const node=group('sampleStep'+(match?' reached':'')+(key==='fail'?' rejected':''),
          e('small','',match?dateText(event.at):'0'+(i+1)),e('strong','',name));
        if(match)node.append(e('code','',event.observed||event.ref?.slice(0,12)||sample.id));
        progress.append(node);
      });
      box.append(progress);
      box.append(muted(sample.status==='passed'?'示例已通过。首轮重启后重复发奖，修订后五项检查符合预期。':
        sample.finished?'示例已暂停自动处理，可打开成员窗口核对详情。':'正在接力。每端独立同步，完成后会保留任务记录。'));
    }
    box.append(row(group('',e('h3','','离线与重启自检'),muted('用临时团队验证发起人离线、重启补收和重复消息去重。')),run));
    if(studio?.trial){
      const r=studio.trial;
      box.append(group('teamSuccess',pill('自检已通过','green'),e('code','',r.id),e('span','','第 1 轮驳回　→　第 2 轮通过　·　Alpha 重新上线'),e('small','',dateText(r.at))));
    }
    if(studio?.ready||studio?.prepared){
      box.append(group('desks',row(group('',e('h2','','独立联调窗口'),muted('可在 Alpha 新建文档任务，切到 Bravo 交付正文，再由 Charlie 复核。关闭窗口保留数据。')),
          studio.ready?btn('停止联调服务',async()=>{if(confirm('停止三个联调客户端和独立联调主机？联调数据会保留。'))await call('studio',{mode:'stop'});},'plain'):pill('数据已保留','muted')),
        bar(btn('打开三个窗口',()=>call('studio',{mode:'openAll'}),'primary'),...ids.map(k=>btn('打开 '+bot(k),()=>call('studio',{mode:'open',member:k}))))));
    }
    return box;
  }
  function welcome(){
    const diagram=group('routeDiagram',...ids.map((k,i)=>group('routePoint',avatar(k),e('strong','',bot(k)),e('small','',['提出需求','执行交付','独立验收'][i]))));
    const hero=group('teamHero',group('heroCopy',e('strong','eyebrow','AGENT2AGENT   /   01 — 03'),e('h1','','让三位 Agent 接力完成一项需求'),
      e('p','','在各自的 Codex 里派单、交付和复核。主机在线，发起人就能离线。')),diagram);
    return [hero,connectBox(),studioPanel()];
  }
  function admin(){
    const h=team.host,panels=[];
    const toggle=async()=>{
      if(confirm(h.live?'停止团队监听后，所有成员都会离线。确定继续？':'重新开启团队主机监听？'))
        await call(h.live?'stopHost':'startHost',{confirmed:true});
    };
    if(h.configured){
      const box=surface(row(group('',e('h2','','团队主机 · '+h.team),muted((h.host==='127.0.0.1'?'仅本机访问':'指定网卡监听')+'　·　'+h.host+':'+h.port)),bar(pill(h.live?'运行中':'已停止',h.live?'green':'muted'),btn(h.live?'停止主机':'启动主机',toggle))),
        transfer(h.link),muted('把地址交给指定成员。地址包含服务证书指纹，仅凭地址无法加入。证书到期日 '+dateText(h.validTo)+'。'));
      if(h.host==='127.0.0.1')box.append(notice('该地址只允许本机访问。要跨电脑使用，请在另一台常在线主机上建立团队，或按部署说明更换主机地址。'));
      if(h.live)box.append(e('h3','','开放 10 分钟配对'),bar(...ids.map(k=>btn(
        (h.invites[k]>Date.now()?'续开 ':'邀请 ')+bot(k),async()=>{
          if(confirm('仅开放 '+bot(k)+' 的配对申请，有效期 10 分钟。仍需你核对设备。'))await call('invite',{self:k,confirmed:true});
        }))));
      const active=h.devices.filter(d=>!d.revoked);
      for(const d of active.sort((a,b)=>Number(!!a.approved)-Number(!!b.approved))){
        const self=d.device===team.device?.device;
        const approve=async()=>{
          if(confirm('已向对方核对 '+d.code+'，允许 '+d.label+' 以 '+bot(d.self)+' 加入团队？'))
            await call('authorize',{device:d.device,code:d.code,confirmed:true});
        };
        const revoke=async()=>{
          if(confirm('撤销 '+d.label+' 的设备访问？原设备已取得的本地副本无法自动收回。'))
            await call('revoke',{device:d.device,code:d.code,confirmed:true});
        };
        box.append(row(group('',e('strong','',bot(d.self)+' · '+d.label+(self?'（本机）':'')),muted((d.kind==='agent'?'外部 Agent · ':'')+(d.approved?'已核对设备':'与对方核对配对码 '+d.code))),
          bar(!d.approved?btn('核对并允许',approve,'primary'):null,!self?btn(d.approved?'撤销':'拒绝',revoke,'danger'):null)));
      }
      const api=e('details','teamFold');api.append(e('summary','','接入其他 Agent · A2A 1.0'),transfer(h.card,'复制名片地址'),
        muted('通过 Agent Card 发现 JSON-RPC 接口。每个 Agent 都要独立申请配对，不能共享个人登录信息。'));
      box.append(api);panels.push(box);
    }
    if(team.paired){
      const p=team.policy,d=team.device;
      const conn=surface(row(group('',e('h2','',d.team+' · '+bot(team.self)),muted(d.label+'　·　'+d.host+':'+d.port)),pill(team.connected?'已连接':team.pairing?'待核对':'未连接',team.connected?'green':'amber')));
      if(team.pairing)conn.append(e('strong','pairCode',d.code),muted('请管理员在主机上核对这组配对码。通过后自动同步。'));
      if(!team.studio.seat){
        conn.append(row(group('',e('h3','','本机代码执行'),muted(p.enabled?(p.paused?'已暂停':p.autoAccept?'仅信任选定的成员':'默认逐次批准'):'尚未开启。文档、素材和人工复核可以独立使用。')),
          btn('配置本机授权',forms.settings,'','lock')),muted('最低保留 '+p.minRemaining+'%　·　工作树写入 '+(p.allowWrite?'允许':'关闭')+'　·　自动推送 '+(p.autoPush?'允许':'关闭')),
          row(muted('接单、代码写入、分支推送和资料共享均由成员本人决定。'),bar(btn('检测登录与额度',async()=>{
            const v=await api({action:'probe'});toast(v.codex.available?'最低剩余额度 '+v.codex.remaining+'%':v.codex.detail,!v.codex.available);
          }),btn('断开本机',async()=>{
            if(confirm('本机会停止接单，原记录保留。要彻底取消访问，请管理员同时撤销该设备。'))await call('leave',{confirmed:true});
          },'danger'))));
      }
      panels.unshift(conn);
    }else if(!h.configured)panels.push(connectBox());
    else if(!team.studio.seat)panels.push(surface(row(group('',e('h2','','当前为独立主机'),muted('成员可另行申请加入，在个人设备管理执行权限。')),btn('加入团队',forms.join))));
    if(!team.studio.seat)panels.push(studioPanel());
    return [title('组队与授权','核对服务身份、成员设备和这台电脑的执行范围。'),...panels];
  }
  function tag(t){
    if(t.pending)return pill('待同步','amber');
    if(t.waitingFor.length&&!finish(t))return pill('等 '+t.waitingFor.length+' 项前置','muted');
    if(t.approval)return pill('待批准','amber');
    if(t.gate)return pill('需处理','amber');
    if(t.status==='queued')return pill(t.stage==='review'?'待验收':t.round>1?'待返工':'待执行','blue');
    return pill(phases[t.status]||t.status,({passed:'green',blocked:'red',question:'amber',working:'blue',reviewing:'blue'})[t.status]||'muted');
  }
  function nextText(t){
    if(t.pending)return '已在本机受理，正在等待团队确认。';
    if(t.status==='passed')return '本轮独立验收已通过。未合并或对外发布。';
    if(t.waitingFor.length)return '等待全部前置任务通过。';
    if(t.gate||t.reason)return t.gate||t.reason;
    if(t.approval)return '授权后会使用本机 Codex 额度。';
    if(t.status!=='queued')return phases[t.status];
    if(!team.peers[t.assignedTo]?.online)return '等待 '+bot(t.assignedTo)+' 上线。';
    if(t.local&&t.kind==='code'&&!team.policy.enabled)return '尚未允许本机执行代码任务，请到组队与授权中配置。';
    return '下一步由 '+bot(t.assignedTo)+(t.stage==='review'?' 独立验收':t.round>1?' 根据上一轮意见返工':' 提交交付物')+'。';
  }
  function actions(t){
    const controls=bar();
    const ctl=(action,label,warning,cls='')=>btn(label,async()=>{
      if(!warning||confirm(warning))await call(action,{id:t.id,version:t.version,confirmed:!!warning});
    },cls);
    if(t.pending){
      if(t.status==='draft')controls.append(ctl('cancel','撤回待发','撤回这条尚未确认的需求？','danger'));
      return controls;
    }
    if(t.canReply)controls.append(btn('答复并继续',()=>forms.textAction(t,'reply'),'primary'));
    if(t.canRetry)controls.append(ctl('retry','核对后重试','已核对上次执行、工作树与外部交付回执，允许重试？'));
    if(t.approval&&team.policy.enabled)controls.append(ctl('approve','批准本机执行','仅批准当前版本与阶段，可能消耗本机 Codex 额度。','primary'));
    if(t.local&&t.status==='queued'&&t.kind==='code'&&!team.policy.enabled)controls.append(btn('设置执行权限',()=>go('network'),'primary'));
    if(t.canSubmit){
      if(t.stage==='build')controls.append(btn(t.round===1?'提交交付物':'提交返工版本',()=>forms.submit(t,'done'),'primary'));
      else controls.append(btn('复核通过',()=>forms.submit(t,'pass'),'primary'),btn('驳回',()=>forms.submit(t,'fail'),'danger'));
      controls.append(btn('请发起人澄清',()=>forms.submit(t,'question')),btn('报告受阻',()=>forms.submit(t,'blocked')));
    }
    if(!finish(t))controls.append(btn('留言',()=>forms.textAction(t,'note')));
    if(t.owner===team.self&&t.status!=='cancelled'){
      if(!finish(t))controls.append(t.status==='paused'?ctl('resume','恢复'):ctl('pause','暂停','暂停后将中止本轮在途执行。确定继续？'));
      controls.append(btn('修订',()=>forms.compose(t)));
      if(!finish(t))controls.append(ctl('cancel','取消任务','确认取消？已有交付和已推送提交会保留。','danger'));
    }
    return controls;
  }
  function evidence(t){
    const list=e('div','teamEntries');
    const timeline=[...t.events,...(t.notes||[]).map(n=>({...n,type:'note'}))].sort((a,b)=>a.at.localeCompare(b.at)).reverse();
    if(tab==='versions'){
      for(const r of [...(t.revisions||[])].reverse()){
        list.append(group('teamEntry',row(e('b','','修订 '+r.revision),e('small','',dateText(r.at))),e('strong','',r.title),
          r.criteria?e('p','wrap',r.criteria):null,detailImages(ui,t.id,r.images),muted(r.reason||'初次创建'),
          r.workflow?e('code','teamHash','WORKFLOW.md · '+r.workflow):null));
      }
      for(const x of [...(t.attempts||[])].reverse())
        list.append(group('teamEntry',row(e('strong','',bot(x.member)+' · '+(x.stage==='build'?'执行':'验收')),muted(dateText(x.startedAt))),
          muted('第 '+x.round+' 轮　·　'+(events[x.outcome]||x.outcome)+'　·　'+({owner:'本人发起',manual:'逐次确认',auto:'可信接单'})[x.authorization])));
    }else{
      for(const x of timeline){
        if(tab==='proof'&&!['done','pass','fail','invalid','blocked','question','reply','limit'].includes(x.type))continue;
        const entry=group('teamEntry',row(bar(pill(events[x.type]||x.type,x.type==='pass'?'green':x.type==='fail'?'red':'muted'),
          e('strong','',bot(x.from)),x.round?muted('第 '+x.round+' 轮'):null),e('small','',dateText(x.at))),
          x.revision&&x.revision!==t.revision?muted('旧版 · 修订 '+x.revision):null,e('div','wrap',x.text));
        if(x.body)entry.append(e('div','docBody wrap',x.body));
        if(x.rule)entry.append(e('code','teamHash','规则自动答复 · WORKFLOW.md · '+x.rule));
        if(x.expected)entry.append(e('p','wrap','预期　'+x.expected),e('p','wrap','实测　'+x.observed));
        if(x.evidence&&x.type!=='create')entry.append(e('p','wrap',x.evidence));
        if(x.run)entry.append(muted(x.run.environment+' · 退出码 '+x.run.exitCode),e('p','wrap',x.run.steps));
        if(x.material)for(const item of x.material.items){
          const m=item.image;
          entry.append(muted('#'+item.number+' · '+m.format.toUpperCase()+' · '+m.width+' × '+m.height+' · '+(m.alpha?'含透明通道':'无透明通道')),e('code','teamHash',item.digest));
        }
        if(x.ref){
          const detail=e('details','teamFold');
          detail.append(e('summary','','交付版本与检查记录'),e('code','teamHash','交付 '+x.ref),e('code','teamHash','基线 '+x.base));
          if(x.run)for(const [k,v] of [['构建',x.run.digest],['日志',x.run.logHash],['画面',x.run.screenHash]])if(v)detail.append(e('code','teamHash',k+' '+v));
          for(const q of x.checks||[])detail.append(muted(q.name+'　退出码 '+q.exitCode));
          for(const dep of x.inputs||[])detail.append(e('code','teamHash',dep.id+'　'+dep.ref));
          entry.append(detail);
        }
        list.append(entry);
      }
    }
    if(!list.children.length)list.append(muted('暂时没有这类记录。完成交付后可以在这里查看对应版本和验收结果。'));
    return list;
  }
  function exportTask(t){
    const data={...t,exportedAt:new Date().toISOString()};
    const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
    const a=e('a');a.href=url;a.download='CodexTeam-'+t.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),12000);
  }
  function taskDetail(t){
    const detail=surface(row(bar(tag(t),e('code','',t.id),muted('修订 '+t.revision+' · 第 '+t.round+' 轮')),
      btn('导出',()=>exportTask(t),'plain','export')),e('h2','wrap',t.title),
      bar(...[t.owner,t.worker,t.reviewer].map((k,i)=>group('route',avatar(k),e('span','',bot(k)),muted(['发起','执行','验收'][i])))),
      notice(nextText(t),t.status==='passed'?'good':''),actions(t));
    if(t.dependencies.length){
      const deps=bar(e('small','','前置任务'));
      for(const id of t.dependencies){
        const dep=team.tasks.find(d=>d.id===id);
        deps.append(dep?btn(dep.title+' · '+(phases[dep.status]||dep.status),()=>focus(id),'link'):muted('一项关联任务'));
      }
      detail.append(deps);
    }
    const selection=t.selection&&team.exchange.selections.find(r=>r.id===t.selection);
    if(selection)detail.append(e('div','docBody wrap','选稿 · '+selection.entries.map(v=>'#'+v.number+' '+v.use).join('、')+'\n'+selection.reason));
    detail.append(group('criteriaSection',row(e('h3','','详情描述'),muted(types[t.kind]+' · '+priority[t.priority]+'优先级')),
      t.criteria?e('p','wrap',t.criteria):!t.images?.length?muted('未填写详情描述'):null,detailImages(ui,t.id,t.images)));
    if(t.group)detail.append(muted('目标　'+t.group));
    const tabs=group('teamTabs',...Object.entries({proof:'交付与验收',chat:'全部记录',versions:'修订与尝试'}).map(([v,name])=>btn(name,()=>{tab=v;redraw();},tab===v?'active':'')));
    detail.append(tabs,evidence(t));return detail;
  }
  function workbench(){
    const m=team.metrics;
    const items=[title('团队工作台',team.studio.seat?'本机联调 · 使用独立进程和数据库，不调用模型。':
      '按当前版本交接，由另一位成员独立核验。',btn('拆分需求',forms.plan,'','route'),btn('新建任务',()=>forms.compose(),'primary','plus'))];
    const important=team.inbox.filter(x=>!x.read).length;
    const stats=group('teamStats',...[['全部任务',m.total,'all'],['未读提醒',important,'decisions'],['正在执行',m.active,'active'],['已通过',m.passed,'passed']].map(([label,n,value])=>{
      const b=btn('',()=>{if(value==='decisions')go(value);else{filter=filter===value?'all':value;search='';redraw();}},'metric '+(filter===value?'on':''));
      b.append(e('small','',label),e('strong','',n));return b;
    }));
    items.push(stats);
    if(!team.tasks.length){
      items.push(surface(group('noTasks',group('teamOptionIcon',icon('route')),e('h2','','派发第一项任务'),
        muted('先试一份文档。选择执行成员和验收成员，写明交付要求，再从各自的窗口或 Codex 接力。'),
        bar(btn('创建文档任务',()=>forms.compose(),'primary','plus'),btn('查看成员与权限',()=>go('network'))))));
      return items;
    }
    const list=e('div','teamList'),detail=e('div','teamDetail');
    const input=e('input','teamSearch');input.type='search';input.placeholder='检索标题、成员、证据或留言';input.value=search;
    input.setAttribute('aria-label','检索团队任务');input.id='teamQuery';
    const rows=e('div','surface teamRail');
    const category=forms.select('filter',{all:'全部',open:'未完成',active:'执行中',mine:'我负责',passed:'已通过'},filter);
    category.setAttribute('aria-label','筛选任务');
    function fill(){
      const q=search.toLowerCase().trim();
      const tasks=team.tasks.filter(t=>(!q||JSON.stringify([t.id,t.title,t.group,t.owner,t.worker,t.reviewer,t.criteria,t.events,t.notes]).toLowerCase().includes(q))
        &&(filter==='all'||filter==='active'&&['working','reviewing'].includes(t.status)||filter==='mine'&&t.local&&!finish(t)||filter==='open'&&!finish(t)||t.status===filter));
      if(!tasks.some(t=>t.id===selected)){selected=tasks[0]?.id;tab='proof';}
      const selectedTask=tasks.find(t=>t.id===selected);
      list.replaceChildren(...tasks.map(t=>{
        const item=btn('',()=>{selected=t.id;tab='proof';fill();},'teamTask '+(selected===t.id?'chosen':''));
        item.dataset.task=t.id;
        item.append(row(tag(t),e('small','',dateText(t.updatedAt))),e('strong','wrap',t.title),
          row(e('small','',types[t.kind]+' · '+bot(t.assignedTo||t.worker)),e('small','','第 '+t.round+' 轮')));
        return item;
      }));
      if(!tasks.length)list.append(muted('没有符合条件的任务。'));
      detail.replaceChildren(selectedTask?taskDetail(selectedTask):surface(muted('调整左侧条件，或查看全部任务。')));
    }
    input.oninput=()=>{search=input.value;fill();};
    category.onchange=()=>{filter=category.value;fill();};
    rows.append(group('teamFind',input,category),list);
    fill();
    items.push(group('teamLayout',rows,detail));
    items.push(muted('项目简报　累计 '+m.attempts+' 次处理　·　'+m.reviewFailures+' 次驳回　·　最长排队 '+m.oldestWaitSeconds+' 秒　·　'+m.blocked+' 项受阻或待决定'));
    return items;
  }
  function inbox(){
    const list=surface();
    for(const n of team.inbox){
      list.append(row(group('',bar(pill(noticeNames[n.kind]||n.kind,n.read?'muted':'blue'),e('strong','wrap',n.title),muted(dateText(n.stamp))),e('p','wrap',n.text)),
        bar(btn('查看',async()=>{if(!n.read)await call('markRead',{key:n.key});if(['asset','selection'].includes(n.kind))go('gallery');else focus(n.id);}))));
    }
    if(!team.inbox.length)list.append(muted('暂无需处理的事项。授权、答复、选稿、阻塞和交付结果会汇总到这里。'));
    return [title('我的收件箱','每个任务按最新状态提醒。标记已读不会自动批准工作。',btn('全部标为已读',()=>call('markRead'),'', 'check')),list];
  }
  function render(value,page){
    team=value;current=page;
    const shared=pages.includes(page);
    const count=value?.inbox?.filter(n=>!n.read).length||0;
    $('teamBadge').hidden=!count;$('teamBadge').textContent=count;
    header.hidden=!shared;
    document.body.classList.toggle('isolatedSeat',!!value?.studio?.seat);
    if(!shared){key='';return;}
    const v=value||{};
    $('project').textContent=v.device?.team||v.host?.team||'Agent2Agent';
    const status=v.studio?.seat?'本机联调':v.pairing?'待核对':v.connected?'团队已连接':v.paired?'离线':'本机就绪';
    pill(status,v.paired&&!v.connected?'amber':'green',$('mode'));
    $('members').replaceChildren(...ids.map(k=>group('agent',avatar(k),e('span','',bot(k)),e('small',v.peers?.[k]?.online?'up':'',
      v.self===k?'本机':v.peers?.[k]?.online?'在线':v.peers?.[k]?.devices?'离线':'未接入'))));
    const identity=v.paired?group('teamIdentity',avatar(v.self),e('strong','',bot(v.self))):e('small','','A2A 1.0');
    const busy=e('small','','正在处理…');busy.id='teamBusy';busy.hidden=!working;
    header.replaceChildren(busy,identity);
    if(v.paired)header.append(btn('同步',()=>call('refresh'),'plain','refresh'));
    if(v.policy?.enabled)header.append(btn(v.policy.paused?'恢复接单':'暂停接单',()=>call('pauseDevice',{paused:!v.policy.paused}),'',''));
    const snapshot=JSON.stringify([page,v.paired,v.connected,v.error,v.localError,v.host,v.device,v.policy,v.pairing,v.tasks,v.inbox,v.pending,v.conflicts,
      v.exchange,v.vault,v.studio,ids.map(k=>v.peers?.[k]?.online)]);
    if(key===snapshot)return;
    const keepInput=document.activeElement?.id==='teamQuery';
    const index=keepInput?document.activeElement.selectionStart:0;
    const oldScroll=panel.querySelector('.teamList')?.scrollTop||0;
    let nodes=[];
    if(v.error||v.host?.error||v.localError)nodes.push(notice(v.error||v.host?.error||v.localError));
    if(v.paired&&v.conflicts.length)nodes.push(notice('有操作未生效。'+v.conflicts.at(-1).message+' 请按当前任务版本核对。'));
    if(v.paired&&v.policy.paused)nodes.push(notice('本机代码执行已暂停，仍可接收任务和回复。'));
    if(page==='network'||v.pairing)nodes.push(...admin());
    else if(!v.paired)nodes.push(...welcome());
    else if(page==='decisions')nodes.push(...inbox());
    else if(page==='gallery')nodes.push(...vault.render());
    else nodes.push(...workbench());
    panel.replaceChildren(...nodes);key=snapshot;
    if(keepInput&&$('teamQuery')){$('teamQuery').focus({preventScroll:true});$('teamQuery').setSelectionRange(index,index);}
    const list=panel.querySelector('.teamList');if(list)list.scrollTop=oldScroll;
  }
  return {pages,render};
}
