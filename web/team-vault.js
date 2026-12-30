import {scopes} from './team-dialog.js';

export function vaultPage(ui,forms) {
  const {e,group,btn,bot,ids,call,state,toast,pill,dateText,redraw,muted,surface,row,bar,title}=ui;
  const {open,input,field,number,select,toggle,options}=forms;
  const status={pending:'待审批',expired:'已到期',granted:'已授权',revoked:'已撤销',declined:'未授权'};
  let view='requests',keyword='';
  const send=(action,data,quiet=false)=>call('assets',{payload:{action,...data}},quiet);
  const numberOf=n=>'#'+String(n).padStart(2,'0');
  function bind(){
    const v=state().vault;
    const {area}=open('整理本机素材','只扫描你选定的本地目录。按文件哈希去重，默认不发送任何文件。历史记录仅读取目录内本人整理的 codex-team-assets.json。','确认绑定并整理',async x=>{
      const r=await send('index',{path:x.path,history:!!x.history,archive:!!x.archive,confirmed:true});
      view='local';redraw();
      setTimeout(()=>toast('已整理 '+r.indexed+' 项，重复 '+r.duplicates+' 项，跳过 '+r.skipped.length+' 项，缺失 '+r.missing.length+' 项。'),100);
    });
    area.append(field('素材专用目录',input('path',v.folder,'F:\\项目\\已授权候选稿',320),'支持 PNG、JPEG、BMP 和 GIF。单文件上限 12 MB。'),
      toggle('archive','在本机独立归档原图，源文件丢失后仍可使用',v.archive),
      toggle('history','读取已整理的历史摘要、提示词和源文件关联',v.history));
  }
  function ask(t,scope='preview'){
    const s=state(),tasks=options(),values=Object.keys(tasks);
    if(!values.length)return toast('请先在工作台创建一个团队任务。',true);
    const task=select('task',tasks,t?.task||values[0]);
    const people=Object.fromEntries(ids.filter(k=>k!==s.self).map(k=>[k,bot(k)]));
    const owner=select('owner',people,t?.owner);
    const {area}=open('申请'+scopes[scope],'只向对应任务的资料主人申请。原图、源工程、历史说明和提示词需要分别批准。','提交申请',async(x,form)=>{
      const numbers=[...form.querySelectorAll('[data-number]:checked')].map(n=>Number(n.dataset.number));
      if(t&&!numbers.length)throw Error('请选择所需的预览编号');
      view='requests';
      return send('request',{task:task.value,owner:owner.value,query:x.query,purpose:x.purpose,scope,preview:t?.id,numbers});
    });
    if(t){task.disabled=true;owner.disabled=true;}
    area.append(field('关联任务',task),field('资料主人',owner),field('查找条件',input('query',t?.query||'','例如 偏日系、年龄感更轻的女法师草稿')),
      field('用途',input('purpose','','例如 比较人物造型并确认方向')));
    if(t)for(const item of t.items){
      const label=toggle('n'+item.number,numberOf(item.number)+' '+item.label);label.querySelector('input').dataset.number=item.number;
      area.append(label);
    }
  }
  function approve(t) {
    const s=state();
    const available=s.vault.records.filter(x=>x.active&&(t.scope==='preview'||t.targets.some(k=>k.master===x.master&&k.number===x.number)));
    const {area}=open('授权'+scopes[t.scope]+'给 '+bot(t.to),t.query+' · '+t.purpose,'确认发送所选版本',async(x,form)=>{
      const numbers=[...form.querySelectorAll('[data-number]:checked')].map(el=>Number(el.dataset.number));
      if(!numbers.length)throw Error('请先选择要分享的内容');
      if(!confirm('将 '+numbers.map(numberOf).join('、')+' 的'+scopes[t.scope]+'发送到团队主机，仅供 '+bot(t.to)+' 获取。已取得的副本不能自动收回。'))return false;
      await send('grant',{id:t.id,numbers,minutes:Number(x.minutes),confirmed:true});
    });
    area.append(field('有效时长（分钟）',number('minutes',60,1,10080)));
    if(t.scope==='original')area.append(muted('本次分享会包含原文件名及图片规格。授权前请核对文件名中没有私人信息。'));
    if(!available.length)area.append(muted('没有对应的可用版本。请在「本机归档」中绑定并整理素材。'));
    const search=input('q','','按编号或标签过滤',100,false);
    const rows=e('div','grantRows');area.append(search,rows);
    for(const item of available){
      const label=toggle('art'+item.number,numberOf(item.number)+' '+item.label);
      label.querySelector('input').dataset.number=item.number;
      const line=group('assetCheck',label,e('small','',item.master.slice(0,12)+' · '+item.tags+(item.archived?' · 已归档':'')));
      if(t.scope==='history')line.append(muted(item.reason||'缺少原始决策依据'));
      if(t.scope==='source'&&!item.hasSource||t.scope==='prompt'&&!item.hasPrompt)label.querySelector('input').disabled=true;
      rows.append(line);
    }
    search.oninput=()=>{for(const r of rows.children)r.hidden=!r.textContent.toLowerCase().includes(search.value.trim().toLowerCase());};
  }
  function reject(t){
    const {area}=open('不予授权','仅告知处理结果，不上传文件。','确认',x=>send('decline',{id:t.id,confirmed:true,response:x.response}));
    area.append(field('原因（可选）',input('response','','例如 历史原件已缺失',300,false)));
  }
  function thumb(data){
    const image=e('img');image.alt=numberOf(data.number)+' '+data.label;
    image.src='data:image/png;base64,'+data.bytes;
    return image;
  }
  async function local(n){
    const data=await send('localPreview',{number:n},true);
    const {area}=open('本机预览',data.label,'关闭',()=>true);
    area.append(group('assetSingle',thumb(data)),e('code','teamHash',data.master));
  }
  async function see(t) {
    const {area,ok}=open('比较候选稿','在采用的图下方填写范围。留空表示不采用。确认后可以向原成员派发修改需求。','记录选稿',async x=>{
      const choices=t.items.map(i=>({number:i.number,use:x['range'+i.number]?.trim()})).filter(c=>c.use);
      if(!choices.length)throw Error('请至少填写一张图的采用范围');
      view='selections';await send('select',{id:t.id,reason:x.reason,choices});
    });
    const grid=e('div','imageGrid');
    area.append(grid,field('本次选择依据',input('reason','','说明选中这些版本的依据',500)));
    ok.disabled=true;
    for(const item of t.items) {
      if(!grid.isConnected)return;
      const data=await send('get',{id:t.id,number:item.number},true);
      grid.append(group('previewTile',thumb(data),bar(e('b','',numberOf(item.number)),e('span','wrap',item.label),
        item.status==='adopted'?pill('已采用','green'):null),muted(item.master.slice(0,16)),
        input('range'+item.number,'','采用范围，如脸型、服装',140,false)));
    }
    ok.disabled=false;
  }
  async function get(t,i) {
    const data=await send('get',{id:t.id,number:i.number},true);
    const bytes=Uint8Array.from(atob(data.bytes),c=>c.charCodeAt(0));
    if(['history','prompt'].includes(t.scope)){
      const {area}=open(scopes[t.scope],i.label,'关闭',()=>true);area.append(e('p','wrap',new TextDecoder().decode(bytes)));return;
    }
    const a=e('a');a.href=URL.createObjectURL(new Blob([bytes]));a.download=data.name;a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
    toast('已核对文件指纹。请在下载目录确认保存结果。');
  }
  function requestBox(t){
    const s=state(),owner=t.owner===s.self;
    const task=s.tasks.find(v=>v.id===t.task);
    const b=surface(row(bar(e('strong','',bot(t.to)+' 向 '+bot(t.owner)+' 申请'+scopes[t.scope]),
      pill(status[t.status],t.status==='pending'?'amber':t.status==='granted'?'green':'muted')),muted(dateText(t.created))),
      e('h3','wrap',t.query),muted('用途　'+t.purpose),muted((task?.title||t.task)+' · 修订 '+t.revision+' · '+dateText(t.until)+' 到期'));
    if(t.response)b.append(muted(t.response));
    if(t.targets.length)b.append(muted('指定稿件　'+t.targets.map(c=>numberOf(c.number)).join('、')));
    if(t.status==='pending'&&owner)b.append(bar(btn('审批范围',()=>approve(t),'primary'),btn('不予授权',()=>reject(t))));
    if(t.status==='granted'){
      b.append(muted('已授权　'+t.items.map(c=>numberOf(c.number)).join('、')));
      for(const i of t.items)if(i.image)b.append(muted(numberOf(i.number)+'　'+i.name+' · '+i.image.width+' × '+i.image.height+' · '+(i.image.alpha?'含透明通道':'无透明通道')+' · '+i.digest.slice(0,16)));
      if(owner)b.append(btn('撤销授权',async()=>{
        if(confirm('停止此授权的后续下载。已交付的副本无法自动收回。'))await send('revoke',{id:t.id,confirmed:true});
      },'danger'));
      else if(t.scope==='preview')b.append(bar(btn('比较并选稿',()=>see(t),'primary'),
        ...['original','history','source','prompt'].map(k=>btn('申请'+scopes[k],()=>ask(t,k)))));
      else b.append(bar(...t.items.map(i=>btn((['history','prompt'].includes(t.scope)?'查看 ':'下载 ')+numberOf(i.number),()=>get(t,i)))));
    }
    return b;
  }
  function render(){
    const s=state(),v=s.vault,x=s.exchange;
    if(s.studio.seat)return [title('素材与选稿','联调席位不读取个人目录。请使用自己已配对的成员窗口设置授权。')];
    const tabs=group('teamTabs',...Object.entries({requests:'申请与授权',local:'本机归档',selections:'选稿记录',audit:'审计日志'}).map(([k,label])=>btn(label,()=>{view=k;redraw();},k===view?'active':'')));
    const result=[title('素材与选稿','各类文件分别授权。候选稿按原件哈希去重，预览保留稳定编号。',btn('整理本机素材',bind),btn('申请预览',()=>ask(),'primary','gallery')),tabs];
    if(view==='requests'){
      if(!x.requests.length)result.push(surface(e('h2','','从一个任务开始'),muted('在工作台创建素材需求，再点「申请预览」。资料主人确认后，你可以对照编号选稿，并分别申请原图和历史依据。')));
      else result.push(...x.requests.map(requestBox));
    }
    if(view==='selections'){
      if(!x.selections.length)result.push(surface(muted('收到授权预览后，可通过「比较并选稿」记录采用范围和修改依据。')));
      for(const r of x.selections)result.push(surface(row(e('b','',bot(r.by)+' 的选稿决定'),muted(dateText(r.at))),e('p','wrap',r.reason),
        ...r.entries.map(i=>group('docBody',e('b','wrap',numberOf(i.number)+'　'+i.use),e('code','teamHash',i.master))),
        r.by===s.self?btn('发起关联修改',()=>forms.compose(null,r),'primary'):null));
    }
    if(view==='audit'){
      const box=surface(e('h2','','最近的项目资料访问'));
      const actions={request:'申请',grant:'授权',revoke:'撤销',decline:'拒绝',select:'选稿',get:'获取',verified:'复核规格'};
      if(!x.audit.length)box.append(muted('尚无访问记录。'));
      for(const a of x.audit)box.append(row(group('',e('b','',bot(a.actor)+' · '+actions[a.op]+' · '+scopes[a.scope]),
        muted(a.task+' · '+bot(a.owner)+' → '+bot(a.to)+' · '+a.versions.map(i=>numberOf(i.number)+' '+i.master.slice(0,8)).join(' '))),
        group('',pill(a.outcome==='denied'?'拒绝':a.outcome==='delivered'?'交付成功':status[a.outcome]||'已记录',a.outcome==='denied'?'red':'muted'),muted(dateText(a.at)))));
      result.push(box);
    }
    if(view==='local'){
      const local=surface(row(group('',e('h2','','本机目录'),muted(v.folder||'未绑定。不会扫描 Codex 私人对话或默认目录。')),
        v.folder?btn('解除绑定',async()=>{if(confirm('停止从该目录查找和发送资料。已授权的主机副本请到「申请与授权」单独撤销。'))await send('unbind',{confirmed:true});},'danger'):null));
      if(v.folder) {
        const q=input('keyword',keyword,'按名称、标签和记录出处筛选',120,false),rows=e('div');
        const fill=()=>{
          rows.replaceChildren();
          for(const r of v.records.filter(r=>[r.label,r.tags,r.origin,r.reason,numberOf(r.number)].join(' ').toLowerCase().includes(keyword.toLowerCase()))){
            const availability=r.missing?(r.archived?'原件缺失，归档可用':'原件缺失，未归档'):(r.archived?'已归档':'仅原路径');
            rows.append(row(group('',e('strong','wrap',numberOf(r.number)+' '+r.label),muted(r.tags+' · '+availability+' · '+r.master.slice(0,16)),
              muted((r.origin?r.origin+'　':'')+(r.reason||'缺少原始决策依据'))),r.active?btn('本机预览',()=>local(r.number)):pill('缺失','amber')));
          }
        };
        q.oninput=()=>{keyword=q.value;fill();};fill();
        local.append(q,rows);
      }
      result.push(local);
    }
    return result;
  }
  return {render};
}
