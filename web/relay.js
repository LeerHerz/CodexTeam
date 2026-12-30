// An explicit local-only surface. All external strings are rendered as text.
export function createRelayView({$,elem,icon,pill,avatar,botName,dateText,act,toast,ids}) {
  let state, selected, editing, device, last='', tab='proof';
  const form=$('relayForm'), field=k=>form.elements.namedItem(k);
  const deviceForm=$('relayDeviceForm');
  const op=(op,params={},done)=>act('relay',{op,...params},done);
  const button=(text,handler,cls='',glyph)=>{
    const b=elem('button',cls);
    b.type='button';
    if (glyph) b.append(icon(glyph));
    b.append(text);
    b.onclick=handler;
    return b;
  };
  const message=(text,cls='')=>elem('p',cls,text);
  const group=(cls,...nodes)=>{
    const el=elem('div',cls);el.append(...nodes);return el;
  };
  const info=(title,body)=>{
    const el=elem('details','relayInfo');
    el.append(elem('summary','',title),body);
    return el;
  };
  const labels={passed:['已通过','green'],cancelled:['已取消','muted'],paused:['已暂停','muted'],
    blocked:['受阻','red'],question:['待答复','amber'],queued:['待执行','blue'],draft:['待同步','muted'],
    working:['执行中','blue'],reviewing:['验收中','blue']};
  const actionLabels={create:'提出需求',claim:'领取任务',done:'交付',pass:'验收通过',fail:'驳回',
    cancel:'取消',pause:'暂停',resume:'恢复',invalid:'证据不足',limit:'转人工',blocked:'受阻',
    question:'请求澄清',reply:'答复',expire:'到期',expired:'执行权到期',retry:'重试',revise:'修订',invalidate:'前置变更'};
  const stage=t=>t.stage==='review'?'验收':t.round>1?'返工':'执行';
  function tag(t){
    if (t.pending) return pill('待同步','muted');
    if (t.status==='queued') {
      if (t.waitingFor.length) return pill('等前置','violet');
      if (!state.peers[t.assignedTo].online) return pill('等上线');
      if (t.approval) return pill('待批准','amber');
      if (t.gate) return pill('受阻','red');
      return pill('待'+stage(t),'blue');
    }
    return pill(...(labels[t.status]||[t.status]));
  }
  function select(id,reset=true){
    selected=id;tab='proof';
    if(reset) $('relayFilter').value='all';
    drawQueue();
  }
  function startSample(){
    op('demo',{},result=>{select(result.id);toast('签到示例已完成，Alpha 已补收两轮记录。');});
  }
  $('relaySample').onclick=startSample;
  $('relayDependencies').onclick=()=>op('dependencies',{},result=>{
    select(result.id);
    toast('程序已通过。打开「角色素材」恢复任务，观察集成何时就绪。');
  });
  $('relayGuideStart').onclick=startSample;
  $('relayNew').onclick=()=>compose();
  $('relayFilter').onchange=()=>drawQueue();
  $('relayAuto').onchange=e=>op('auto',{value:e.target.checked});
  function compose(t) {
    editing=t?{id:t.id,version:t.version,member:t.owner}:null;
    form.reset();
    $('relayFormTitle').textContent=t?'修订演练需求':'新建演练';
    $('relaySubmit').textContent=t?'提交修订':'创建演练';
    $('relayFormNote').textContent=t?'修订后重新执行，受影响的下游任务需重新验收。旧记录保留可查。':'验收结果由模拟情景决定。默认逐次批准，可在成员设置中调整。';
    for (const k of ['member','worker','reviewer']) field(k).replaceChildren(...ids.map(id=>new Option(botName(id),id)));
    field('member').value=t?.owner||'alpha';
    field('member').disabled=!!t;
    field('worker').value=t?.worker||'bravo';
    field('reviewer').value=t?.reviewer||'charlie';
    if(t) for (const k of ['title','criteria','priority','scenario']) field(k).value=t[k];
    filterReviewers();
    const available=state.tasks.filter(item=>item.id!==t?.id && item.status!=='cancelled' && item.version>0);
    $('relayDeps').hidden=!available.length;
    $('relayDeps').open=!!t?.dependencies.length;
    $('relayDepsList').replaceChildren(...available.map(item=>{
      const check=elem('input');check.type='checkbox';check.name='dependencies';check.value=item.id;
      check.checked=t?.dependencies.includes(item.id)||false;
      const label=elem('label');
      label.append(check,elem('span','',item.title+' · '+item.id));
      return label;
    }));
    $('relayCompose').showModal();
  }
  function filterReviewers() {
    const reviewer=field('reviewer');
    for (const option of reviewer.options) option.disabled=option.value===field('worker').value;
    if (field('worker').value===reviewer.value) reviewer.value=ids.find(k=>k!==field('worker').value);
  }
  field('worker').onchange=filterReviewers;
  form.onsubmit=e=>{
    e.preventDefault();
    const data=new FormData(form);
    const params={...Object.fromEntries(data),priority:Number(data.get('priority')),dependencies:data.getAll('dependencies'),...editing};
    op(editing?'revise':'create',params,result=>{
      $('relayCompose').close();
      select(result.id);
      if (result.status==='pending') toast('已保存在发起端，上线后同步。');
    });
  };
  function preferences(id) {
    device=id;
    $('relayDeviceName').textContent=botName(id)+' · 演练设置';
    deviceForm.elements.quota.value=state.peers[id].quota;
    deviceForm.elements.autoAccept.checked=state.peers[id].autoAccept;
    $('relayDevice').showModal();
  }
  deviceForm.onsubmit=e=>{
    e.preventDefault();
    op('device',{member:device,quota:deviceForm.elements.quota.value,autoAccept:deviceForm.elements.autoAccept.checked},
      ()=>$('relayDevice').close());
  };
  const join=(id,online)=>op('device',{member:id,online});
  function drawPeers() {
    const quotas={normal:'额度充足',low:'剩余 10%',unknown:'额度未知',other:'登录异常'};
    $('relayPeers').replaceChildren(...ids.map(id=>{
      const p=state.peers[id], name=botName(id);
      const n=p.inbox.approvals.length+p.inbox.decisions.length+p.inbox.blocked.length;
      const online=button(p.online?'在线':'离线',()=>join(id,!p.online),'presence '+(p.online?'up':'down'));
      online.setAttribute('aria-label',name+(p.online?' 下线':' 上线'));
      online.title='点击让 '+name+(p.online?' 下线':' 上线');
      const settings=button('',()=>preferences(id),'plain','settings');
      settings.setAttribute('aria-label',name+' 演练设置');
      settings.title=name+' 演练设置';
      const meta=group('relayMeta',elem('span','',p.autoAccept?'自动接单':'逐次批准'),
        elem('span',p.quota==='normal'?'':'warn',quotas[p.quota]));
      if (n||p.pending) {
        const target=[...p.inbox.decisions,...p.inbox.approvals,...p.inbox.blocked][0]||state.tasks.find(t=>t.pending&&t.owner===id)?.id;
        meta.append(button(n?n+' 待处理':p.pending+' 待同步',()=>select(target),'link'));
      }
      return group('surface peerCard '+(!p.online?'isOff':''),group('peerHead',avatar(id),elem('strong','',name),online,settings),meta);
    }));
  }
  function drawQueue(){
    const filter=$('relayFilter').value;
    const shown=state.tasks.filter(t=>filter==='all'||(filter==='open'?!['passed','cancelled'].includes(t.status):
      filter==='attention'?(t.approval||!!t.gate||['question','blocked'].includes(t.status)):t.status===filter));
    const current=shown.find(t=>t.id===selected)||shown[0];
    selected=current?.id;
    $('relayCount').textContent=shown.length;
    $('relayList').replaceChildren(...shown.map(t=>{
      const row=button('',()=>select(t.id,false),'relayRow');
      row.dataset.id=t.id;
      row.setAttribute('aria-pressed',String(t.id===selected));
      row.append(group('between',tag(t),elem('small','','第 '+t.round+' 轮')),
        elem('strong','',t.title),group('route',avatar(t.worker),botName(t.worker),icon('arrow'),avatar(t.reviewer),botName(t.reviewer)),
        elem('code','',t.id));
      return row;
    }));
    if(current) drawTask(current);
    else $('relayDetail').replaceChildren(group('empty',icon('inbox'),elem('h2','','此分类下暂无演练'),
      button('查看全部',()=>select(null),'link')));
  }
  function exportTask(t) {
    const a=elem('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify({notice:'仅本机模拟，不能作为实际项目验收依据',...t},null,2)],{type:'application/json'}));
    a.download='CodexTeam-relay-'+t.id+'.json';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  function controls(t) {
    const row=group('relayControls');
    const who=t.assignedTo;
    const command=(name,member=t.owner,other={})=>op(name,{id:t.id,version:t.version,member,...other});
    if (t.pending && t.status!=='draft') {
      row.append(button('让 '+botName(t.owner)+' 上线',()=>join(t.owner,true),'primary'));
      return row;
    }
    if (t.status==='queued'&&!t.waitingFor.length) {
      if(!state.peers[who].online) row.append(button('让 '+botName(who)+' 上线',()=>join(who,true),'primary'));
      else if(t.approval) row.append(button('批准 '+botName(who)+' '+stage(t),()=>command('approve',who),'primary','check'));
      else if(t.gate) row.append(button('检查 '+botName(who)+' 设置',()=>preferences(who),'primary','settings'));
      else row.append(button('让 '+botName(who)+' '+stage(t),()=>command('step',who),'primary','play'));
    }
    if(t.status==='draft') row.append(button('让 '+botName(t.owner)+' 上线',()=>join(t.owner,true),'primary'));
    if(t.status==='blocked') row.append(button('核对后重试',()=>{
      if(confirm('已核对演练现场和已有交付，可以重试？'))command('retry',who,{confirmed:true});
    }));
    if (t.status==='question'&&!t.limit) {
      const answer=elem('form','relayReply');
      const entry=elem('input');
      entry.placeholder='输入 '+botName(t.owner)+' 的答复';entry.name='text';entry.maxLength=600;entry.required=true;
      entry.setAttribute('aria-label','答复演练问题');
      const send=elem('button','primary','答复并继续');send.type='submit';
      answer.onsubmit=e=>{e.preventDefault();command('reply',t.owner,{text:entry.value});};
      answer.append(entry,send);row.append(answer);
    }
    if (t.status!=='cancelled' && t.status!=='draft') row.append(button('修订',()=>compose(t)));
    if (!['passed','cancelled'].includes(t.status)) {
      if (t.status==='paused') row.append(button('恢复',()=>command('resume')));
      else if(t.status!=='draft') row.append(button('暂停',()=>command('pause')));
      row.append(button('取消任务',()=>{if(confirm('取消本条演练？已生成的结果和历史记录将保留。')) command('cancel');},'danger'));
    }
    return row;
  }
  function drawTask(t){
    const detail=$('relayDetail');
    const versions=group('tags',tag(t),elem('code','',t.id),elem('small','','修订 '+t.revision+' · 第 '+t.round+' 轮'));
    const summary=group('relayTitle',group('between',versions,button('导出',()=>exportTask(t),'plain','export')),
      elem('h2','',t.title),group('route',...['owner','worker','reviewer'].map((role,i)=>
        group('labRole',avatar(t[role]),botName(t[role])+' '+['发起','执行','验收'][i]))));
    detail.replaceChildren(summary);
    const next=group('relayNext '+(t.status==='passed'?'success':''),message(t.next),controls(t));
    detail.append(next);
    if (t.dependencies.length) {
      const deps=group('relayLinks',elem('small','','前置任务'));
      for (const id of t.dependencies) {
        const dep=state.tasks.find(d=>d.id===id);
        const suffix=dep?.status==='passed'?'已通过':dep?.status==='cancelled'?'已取消':dep?.status==='paused'?'已暂停':'未完成';
        deps.append(button((dep?.title||id)+' · '+suffix,()=>select(id),'link'));
      }
      detail.append(deps);
    }
    const dependents=state.tasks.filter(item=>item.dependencies.includes(t.id));
    if(dependents.length) {
      const links=group('relayLinks',elem('small','','后续任务'));
      for (const item of dependents) links.append(button(item.title,()=>select(item.id),'link'));
      detail.append(links);
    }
    const proof=t.events.filter(e=>['done','fail','pass','invalid'].includes(e.type));
    const tabs=group('labTabs');
    for (const [k,v] of [['proof','验收证据'],['log','协作记录'],['spec','需求版本']]) {
      const b=button(v,()=>{tab=k;drawTask(t);});
      b.setAttribute('aria-pressed',String(tab===k));
      tabs.append(b);
    }
    detail.append(tabs);
    const body=group('labBody');
    if(tab==='proof') {
      body.append(elem('h3','','验收标准'),message(t.criteria,'bodycopy'));
      if (t.walkthrough) {
        const text='Alpha 派单后下线，Bravo 和 Charlie 完成两轮交接。Alpha 上线后已补收记录。';
        body.append(group('offlineNote',icon('relay'),message(text)));
      }
      if (!proof.length) body.append(message('暂无验收证据。完成交付和独立检查后，每轮结果会列在这里。','proofEmpty'));
      const batches=new Map();
      for (const e of proof) {
        const key=e.revision+'-'+e.round;
        if(!batches.has(key)) batches.set(key,[]);
        batches.get(key).push(e);
      }
      for(const rows of [...batches.values()].reverse()) {
        const e=rows.at(-1), obsolete=e.revision!==t.revision;
        const verdict={pass:['通过','green'],fail:['驳回','red'],done:['待验收','blue'],invalid:['证据不足','amber']};
        const block=elem('article','proofCard'+(obsolete?' obsolete':''));
        const title=group('tags',elem('strong','','第 '+e.round+' 轮'),pill(...verdict[e.type]));
        if (obsolete) title.append(pill('旧版 · 修订 '+e.revision));
        block.append(group('between',title,elem('code','',e.ref?'模拟版本 '+e.ref.slice(0,9):'')));
        for (const r of rows.filter(r=>r.type!=='done'||rows.length===1)) {
          block.append(elem('h3','',botName(r.from)+' · '+r.text));
          if(r.evidence)block.append(message(r.evidence));
        }
        const extra=group('proofExtra');
        for(const r of rows) {
          if (r.type==='done') extra.append(message(botName(r.from)+' 交付 · '+r.text),message(r.evidence));
          for (const q of r.checks||[]) extra.append(message('模拟检查 '+q.name+' · 退出码 '+q.exitCode));
        }
        if(e.ref) extra.append(elem('code','ref','基线 '+e.base+'\n交付 '+e.ref));
        if(extra.childNodes.length) block.append(info('检查记录与模拟版本',extra));
        body.append(block);
      }
    } else if (tab==='log') {
      if (!t.events.length) body.append(message('待发任务尚未同步。'));
      for(const e of t.events){
        const el=elem('article','event');
        el.append(group('eventhead',avatar(e.from),elem('strong','',botName(e.from)),
          elem('small','',(actionLabels[e.type]||e.type)+(e.round?' · 第 '+e.round+' 轮':'')),elem('time','',dateText(e.at))),
          message(e.text,'bodycopy'));
        if(e.evidence) el.append(info('查看证据',elem('pre','',e.evidence)));
        if(e.attemptId) {
          const attempt=t.attempts.find(a=>a.id===e.attemptId);
          if(attempt) el.append(info('查看执行尝试',elem('pre','',[
            '设备 '+attempt.device,'修订 '+attempt.revision,
            '接单依据 '+({manual:'本次批准',owner:'本人发起',auto:'已开启自动接单'}[attempt.authorization]||'测试领取'),
            '尝试 '+attempt.id,'开始 '+attempt.startedAt,
            attempt.finishedAt?'结束 '+attempt.finishedAt:'有效至 '+attempt.expiresAt,
            '结果 '+(actionLabels[attempt.outcome]||attempt.outcome)
          ].join('\n'))));
        }
        body.append(el);
      }
    } else {
      for (const r of [...(t.revisions||[t])].reverse()){
        const block=group('specBlock',group('between',elem('h3','','修订 '+r.revision),elem('small','',dateText(r.at||t.createdAt))),
          elem('strong','',r.title),message(r.criteria,'bodycopy'),
          message(botName(r.worker)+' 执行 · '+botName(r.reviewer)+' 验收 · '+['低','普通','高'][r.priority]+'优先级'));
        if(r.reason) block.append(message(r.reason));
        if(r.dependencies?.length) block.append(message('依赖 '+r.dependencies.join('、')));
        body.append(block);
      }
    }
    detail.append(body);
  }
  return {render(data){
    const content=JSON.stringify(data);
    $('relayAuto').checked=data.auto;
    if(last===content)return;
    const prev=state?.tasks.find(t=>t.id===selected);
    const draft=$('relayDetail').querySelector('.relayReply input');
    last=content;
    state=data;
    $('relayGuide').hidden=data.tasks.length>0;
    $('relaySample').hidden=!data.tasks.length;
    $('relayWorkspace').hidden=!data.tasks.length;
    const issues=Object.entries(data.peers).flatMap(([k,p])=>{
      const msg=p.error||p.conflicts.at(-1)?.message;
      return msg?[botName(k)+' · '+msg]:[];
    });
    const text=data.error||issues.join('　');
    $('relayAlert').hidden=!text;
    $('relayAlert').textContent=text;
    drawPeers();
    drawQueue();
    const next=$('relayDetail').querySelector('.relayReply input');
    if(draft && next && prev?.id===selected && prev.version===state.tasks.find(t=>t.id===selected)?.version) next.value=draft.value;
  }};
}
