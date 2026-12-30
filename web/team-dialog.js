import {detailEditor} from './team-images.js';

export const types={document:'文档与方案',code:'代码与配置',asset:'素材交付',build:'可运行构建'};
export const priority={0:'低',1:'普通',2:'高'};
export const scopes={preview:'编号预览',original:'原图',source:'源工程',history:'历史取舍',prompt:'提示词'};
export function dialogs(ui) {
  const {$,e,group,btn,bot,ids,call,state,go,focus,toast}=ui;
  const dialog=$('teamDialog');
  const field=(title,node,help='')=>{
    const label=e('label','teamField',title);label.append(node);if(help)label.append(e('small','',help));return label;
  };
  function input(name,value='',placeholder='',max=240,required=true){
    const type=max>350?'textarea':'input';
    const node=e(type);
    node.name=name;node.placeholder=placeholder;node.value=value??'';
    node.maxLength=max;node.required=required;node.autocomplete='off';
    if(type==='textarea')node.rows=max>4000?6:3;
    return node;
  }
  function select(name,values,value) {
    const node=e('select');node.name=name;
    for(const [k,v] of Object.entries(values))node.append(new Option(v,k));
    if(value!=null)node.value=value;
    return node;
  }
  function number(name,value,min,max) {
    const node=input(name,value);node.type='number';node.min=min;node.max=max;return node;
  }
  function toggle(name,text,checked=false){
    const node=e('input');node.type='checkbox';node.name=name;node.checked=checked;
    const label=e('label','teamToggle');label.append(e('span','',text),node);return label;
  }
  function close(){if(dialog.open)dialog.close();}
  function open(title,copy,button,submit) {
    const form=e('form','teamForm');
    const header=group('between',e('h2','',title),btn('关闭',close,'plain','close'));
    const area=e('div','teamFields');
    const foot=group('actions',btn('取消',close,''));
    const ok=e('button','primary',button);ok.type='submit';foot.append(ok);
    const error=e('p','teamFormError');error.hidden=true;error.setAttribute('role','alert');
    form.append(header,e('p','teamHint',copy),area,error,foot);
    form.onsubmit=async ev=>{
      ev.preventDefault();if(ok.disabled)return;
      const label=ok.textContent;
      error.hidden=true;ok.disabled=true;ok.textContent='正在处理…';form.setAttribute('aria-busy','true');
      try{
        const result=await submit(Object.fromEntries(new FormData(form)),form);
        if(result!==false && form.isConnected)close();
      }catch(err){
        error.hidden=false;error.textContent=err.message||'操作尚未完成，请核对后重试';
        error.scrollIntoView({block:'nearest'});
      }finally{ok.disabled=false;ok.textContent=label;form.removeAttribute('aria-busy');}
    };
    dialog.replaceChildren(form);
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
    return {form,area,ok,foot};
  }
  const people=Object.fromEntries(ids.map(k=>[k,bot(k)]));
  const options=()=>Object.fromEntries(state().tasks.filter(t=>!t.pending&&t.status!=='cancelled').map(t=>[t.id,t.title+' · '+t.id]));
  function host() {
    const s=state(),ip=Object.fromEntries(s.host.addresses.map(v=>[v,v==='127.0.0.1'?'仅本机 · 127.0.0.1':'团队网络 · '+v]));
    const {area}=open('创建团队','主机要持续在线。跨电脑使用时，选择队友可达的网卡地址。程序不会修改防火墙。','创建并启动',async x=>{
      if(x.host!=='127.0.0.1'&&!confirm('将在 '+x.host+' 的 '+x.port+' 端口启动团队 HTTPS 服务，确定允许局域网设备申请配对？'))return false;
      await call('host',{...x,port:Number(x.port),standalone:x.self==='standalone',confirmed:true});
      go('network');
    });
    area.append(field('团队名称',input('team','','例如 星河工作室',36),'中英文、数字、短横线或下划线'),
      group('grid',field('监听地址',select('host',ip)),field('端口',number('port',47843,1024,65535))),
      group('grid',field('本机身份',select('self',{...people,standalone:'独立主机 · 不占成员席位'},'alpha')),
        field('设备昵称',input('label','桌面工作站','仅团队管理员可见',42))));
  }
  function join() {
    const {area}=open('加入团队','先请管理员开放你的席位，再粘贴主机显示的完整地址。双方核对配对码后才会连接。','申请配对',async x=>{
      await call('join',{...x,confirmed:true});go('network');
    });
    area.append(field('团队地址',input('link','','https://…/#ct2/…',650)),
      group('grid',field('成员身份',select('self',people,'bravo')),field('设备昵称',input('label','','例如 美术工作站',42))));
  }
  function settings(){
    const t=state(),p=t.policy;
    const {area}=open('本机授权','只有本机主人可以更改。代码执行可消耗本人的 Codex 额度。读取不到额度或触及保留线会暂停。','确认本机授权',async(x,f)=>{
      const data={confirmed:true,repo:x.repo,minRemaining:Number(x.minRemaining),instructions:x.instructions,
        trusted:ids.filter(k=>x['trust_'+k])};
      data.proofFolder=(x.proofFolder||'').trim();
      if(data.proofFolder){
        if(!confirm('允许本机 Codex 在以下目录按任务编号和版本核对构建、日志和画面？\n'+data.proofFolder+
          '\n只提交校验值、退出码和填写的说明。不会自动启动构建。清空目录并保存即可关闭。'))return false;
        data.confirmProofFolder=true;
      }
      for(const k of ['enabled','autoAccept','allowWrite','autoPush','paused','autoReply'])data[k]=f.elements.namedItem(k).checked;
      if(data.autoReply){
        const bundle=await call('previewRules',{repo:data.repo},true);
        const pairs=bundle.entries.map((q,i)=>(i+1)+' · '+q.question+'\n'+q.answer).join('\n\n');
        if(!confirm('请核对下列公开答复。仅在你发起的任务、其他参与者均受信任且问题完全相同时自动回复，每轮最多两次。确认授权？\n\n'+pairs))return false;
        data.rulePin=bundle.digest;
      }
      if(data.enabled&&!confirm('确认允许在指定 Git 仓库的独立工作树运行本机 Codex？'+(data.autoPush?' 将允许推送任务分支到 origin。':' 不自动推送。')))return false;
      await call('settings',{policy:data});
    });
    area.append(field('可信 Git 根目录',input('repo',p.repo,'F:\\Project\\repo',1024,false),'必须有初始提交。代码任务会核对 WORKFLOW.md 版本。'),
      field('最低保留额度（%）',number('minRemaining',p.minRemaining,10,90)),
      toggle('enabled','允许本机 Codex 处理代码任务',p.enabled),toggle('paused','暂停本机执行',p.paused),
      toggle('allowWrite','允许写入隔离工作树',p.allowWrite),toggle('autoPush','允许推送到远端任务分支',p.autoPush),
      toggle('autoAccept','自动接受下方可信成员的代码任务',p.autoAccept),
      toggle('autoReply','按 WORKFLOW.md 公开问答自动回复可信成员，每轮最多两次',p.autoReply));
    for(const k of ids.filter(v=>v!==t.self))area.append(toggle('trust_'+k,'信任 '+bot(k),p.trusted.includes(k)));
      area.append(field('Codex 构建证据目录（可选）',input('proofFolder',p.proofFolder||'','留空关闭，选择已有的专用目录',1024,false),
        '只登记当前任务的证据。目录内按「任务编号/v版本」存放 build 文件夹、run.log 和 screen.png 或 screen.mp4。无需开启代码执行。'));
    area.append(field('本机偏好',input('instructions',p.instructions,'仅用于本机执行，不共享给其他成员',1200,false)));
  }
  function compose(t,selection) {
    const s=state(),others=ids.filter(k=>k!==s.self),revising=!!t;
    const locked=!!s.studio.seat;
    const kinds=locked?{document:types.document}:types;
    const worker=select('worker',people,t?.worker||selection?.owner||others[0]);
    const reviewer=select('reviewer',people,t?.reviewer||others.find(k=>k!==worker.value)||s.self);
    const kind=select('kind',kinds,t?.kind||(selection?'asset':'document'));kind.disabled=revising;
    const {area,ok,form}=open(revising?'修订需求':'新建任务',revising?'修订后，相关任务将重新核验。历史版本与证据会保留。':
      locked?'本机联调期间，成员在各自的窗口提交和复核。':'请选择不同成员执行和验收。派发代码任务可能触发对方已授权的执行。',revising?'提交修订':'派发任务',async(x,form)=>{
        const dependencies=[...form.querySelectorAll('[data-dep]:checked')].map(b=>b.dataset.dep);
        const data={title:x.title,criteria:x.criteria,images:editor.serialize(),kind:kind.value,priority:+x.priority,worker:x.worker,reviewer:x.reviewer,dependencies,group:x.group};
        if(selection)data.selection=selection.id;
        if(t)Object.assign(data,{id:t.id,version:t.version});
        const r=await call(t?'revise':'create',data);
        focus(r.id);
      });
    const text=selection?'采用 '+selection.entries.map(c=>'#'+c.number+' 的'+c.use).join('、')+'，提交修改方案':'';
    form.classList.add('teamCompose');
    const title=input('title',t?.title||text,'例如 核对第一关引导与结算');
    const editor=detailEditor(ui,t,input('criteria',t?.criteria||selection?.reason||'',
      '输入文字，或按 Ctrl+V 粘贴图片，最多 4 张',1500,false),ok);
    // Drop the form and unsent pictures when dismissed, including Escape.
    dialog.addEventListener('close',()=>form.remove(),{once:true});
    const hint=e('small','teamHint');
    const update=()=>{
      const messages={document:'由执行方提交正文和依据。验收方按交付指纹独立检查。',asset:'验收者先向执行者申请预览，再申请原图。执行者授权后，交付将绑定具体图片版本。',code:'执行端与验收端应绑定同一 Git 项目。各端分别管理接单、写入、推送和额度。',build:'交付端和验收端分别登记同一构建的版本、运行日志和画面记录。'};
      hint.textContent=messages[kind.value];
      for(const o of reviewer.options)o.disabled=o.value===worker.value;
      if(worker.value===reviewer.value)reviewer.value=ids.find(k=>k!==worker.value);
    };
    worker.onchange=kind.onchange=update;update();
    area.append(field('需求标题',title),editor.box,
      group('grid',field('交付类型',kind),field('优先级',select('priority',priority,t?.priority??1))),hint,
      group('grid',field('执行者',worker),field('独立验收者',reviewer)),
      field('所属目标（可选）',input('group',t?.group||'','用于分组与检索',120,false)));
    const dependencies=Object.entries(options()).filter(([k])=>k!==t?.id);
    if(dependencies.length){
      const details=e('details','teamFold');details.append(e('summary','','前置任务 · 可多选'));
      for(const [id,title] of dependencies){
        const label=toggle('dep_'+id,title,!!t?.dependencies.includes(id));label.querySelector('input').dataset.dep=id;details.append(label);
      }
      area.append(details);
    }
    title.focus({preventScroll:true});
  }
  function plan() {
    const {area}=open('拆分需求','填写各子任务的标题。选定前置任务后，须等它通过才会开始。所有子任务一起提交。','派发任务组',async x=>{
      const items=[...rows.children].map(node=>{
        const pick=k=>node.querySelector('[data-name="'+k+'"]').value.trim();
        return {key:pick('key'),title:pick('title'),criteria:pick('criteria'),worker:pick('worker'),reviewer:pick('reviewer'),
          kind:pick('kind'),after:pick('after').split(/[,，\s]+/).filter(Boolean)};
      });
      const result=await call('plan',{goal:x.goal,items});
      focus(result.tasks?.[0]?.id);
    });
    const rows=e('div','teamSubtasks');
    let seq=0;
    const more=()=>{
      const n=++seq,card=e('fieldset','teamPlanRow');
      const append=(key,title,node)=>{node.dataset.name=key;return field(title,node);};
      const choices=state().studio.seat?{document:types.document}:types;
      const others=ids.filter(k=>k!==state().self);
      card.append(group('between',e('strong','','子任务 '+n),btn('移除',()=>{if(rows.children.length>1)card.remove();},'plain')),
        group('grid',append('key','代号',input('','t'+n,'t1',20)),append('after','前置代号',input('','','如 t1, t2',120,false))),
        append('title','标题',input('','','本项需要完成的工作')),
        append('criteria','详情描述（选填）',input('','','补充这项任务的说明',1500,false)),
        group('teamTriplet',append('kind','类型',select('',choices)),append('worker','执行',select('',people,others[0])),append('reviewer','验收',select('',people,others[1]))));
      rows.append(card);
    };
    more();more();
    area.append(field('目标',input('goal','','例如 完成角色、技能和资源集成',120)),rows,btn('添加子任务',more,'','plus'));
  }
  function textAction(t,op){
    const reply=op==='reply';
    const {area}=open(reply?'答复并继续':'追加留言',reply?t.reason:'仅同一任务的成员可见。留言不会批准工作或替代验收。',reply?'提交答复':'发送留言',x=>call(op,{id:t.id,version:t.version,text:x.text}));
    area.append(field(reply?'答复':'留言',input('text','','请输入获准分享的内容',reply?600:1800)));
  }
  function submit(t,verdict) {
    const review=t.stage==='review',check=['pass','fail'].includes(verdict),body=verdict==='done';
    const proof=t.kind==='build'&&(body||check);
    const title={done:'提交交付物',question:'请发起人澄清',blocked:'报告受阻',fail:'驳回并说明',pass:'确认复核通过'}[verdict];
    const {area}=open(title,review?'本次验收锁定第 '+t.round+' 轮交付，提交前请独立核对需求、版本和证据。':'提交后将记录到团队任务。请勿填写凭证或未授权材料。',title,async x=>{
      const result={verdict,summary:x.summary,evidence:x.evidence,body:x.body,observed:x.observed,expected:x.expected,
        ref:t.ref,checked:!!x.checked,assetRequest:x.assetRequest};
      if(proof) {
        const p=await call('proof',{id:t.id,version:t.version,confirmed:true,build:x.build,log:x.log,screen:x.screen,
          environment:x.environment,steps:x.steps,exitCode:Number(x.code)},true);
        result.proofId=p.id;
      }
      return call('handoff',{id:t.id,version:t.version,result});
    });
    if(check)area.append(e('code','teamHash',t.ref));
    area.append(field(verdict==='question'?'待明确的问题':verdict==='blocked'?'受阻原因':'本次结论',input('summary','','',verdict==='question'?360:720)));
    if(body)area.append(field('交付正文',input('body','','方案、结果、版本或获准的交付说明',8000)));
    if(t.kind==='asset'&&body) {
      const grants=state().exchange.requests.filter(r=>r.task===t.id&&r.revision===t.revision&&r.owner===t.worker&&r.to===t.reviewer&&r.scope==='original'&&r.status==='granted');
      const options=Object.fromEntries(grants.map(r=>[r.id,r.items.map(i=>'#'+i.number+' '+i.name).join('、')+' · '+new Date(r.updatedAt).toLocaleString()]));
      const choice=select('assetRequest',options);
      choice.required=true;
      area.append(field('选择本轮授权的原图',choice,grants.length?'验收会核对这组文件的指纹、尺寸和格式。':'请先让验收者申请原图，再到「素材与选稿」审批。'));
    }
    if(t.kind==='asset'&&check)area.append(e('p','teamHint','请从「素材与选稿」下载本轮全部原图，核对命名、尺寸、透明通道和画面。审美取舍由负责人决定。'));
    if(check)area.append(field('预期',input('expected',(t.criteria?.trim()||t.title).slice(0,600),'',600)),field('实际观察',input('observed','','写明复核结果与差异',900)));
    if(check||body)area.append(field('依据与未覆盖项',input('evidence','','列出步骤、依据、版本和仍需确认的部分',1500)));
    if(proof)area.append(e('p','teamHint','以下路径只用于本机计算 SHA-256。只上传指纹、步骤、环境和退出码。两端必须检验同一构建并各自产生运行日志。'),
      field('本机构建目录或文件路径',input('build','','完整路径',330)),field('运行日志路径',input('log','','.json / .log / .txt',330)),
      field('截图或录屏路径',input('screen','','验收通过时必填',330,verdict==='pass')),
      field('运行环境',input('environment','','引擎、平台、设备或浏览器',180)),field('复现步骤',input('steps','','',600)),
      field('实际运行退出码',number('code',0,-65535,65535)));
    if(verdict==='pass'){
      const checked=toggle('checked','我已独立核对当前版本和全部标准');checked.querySelector('input').required=true;area.append(checked);
    }
  }
  return {field,input,select,number,toggle,open,close,people,options,host,join,settings,compose,plan,textAction,submit};
}
