import {teamFields,readRoster} from './roster.js';
import {createRelayView} from './relay.js';
import {createTeamView} from './team.js';
(() => {
  const $ = id => document.getElementById(id);
  const all = selector => [...document.querySelectorAll(selector)];
  const member = {alpha: 'Alpha', bravo: 'Bravo', charlie: 'Charlie'};
  const ids = Object.keys(member);
  const status = {
    queued: ['排队中', 'muted'], working: ['执行中', 'blue'], reviewing: ['交叉验收', 'blue'],
    question: ['待答复', 'amber'], blocked: ['受阻', 'red'], approval: ['待批准', 'amber'],
    passed: ['已通过', 'green'], cancelled: ['已取消', 'muted'], paused: ['已暂停', 'muted']
  };
  const eventNames = {
    create:'提出需求', created:'提出需求', submit:'提交成果', submitted:'已提交', work:'开始执行',
    assign:'分派任务', accept:'接受任务', start:'开始执行', result:'执行结果', review:'发起验收',
    pass:'验收通过', fail:'验收未通过', rework:'返工', retry:'重试', reply:'回复', answer:'回复',
    pause:'暂停', resume:'继续', cancel:'取消', approve:'批准', error:'错误', blocked:'任务受阻',
    question:'请求澄清', ask:'请求澄清', done:'执行完成', fix:'修复', reject:'退回', notify:'提醒',
    working:'正在执行', reviewing:'正在验收', passed:'已通过', approval:'待批准', paused:'已暂停', cancelled:'已取消'
  };
  const elem = (tag, cls, value) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (value !== undefined) node.textContent = String(value);
    return node;
  };
  function icon(id) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const use = document.createElementNS(ns, 'use');
    use.setAttribute('href', '#i-' + id);
    svg.setAttribute('class', 'icon');
    svg.append(use);
    return svg;
  }
  const safe = value => String(value || '').replace(/(?:xox\w-|xapp-|sk-)[\w-]{4,}/g, '[凭据已隐藏]');
  const botName = key => Object.hasOwn(member,key) ? member[key] : safe(key) || '本机';
  const avatar = key => elem('span', 'avatar ' + (ids.includes(key) ? key : ''), botName(key)[0]);
  function pill(text, cls='muted', node=elem('span')) {
    node.className = 'pill ' + cls;
    node.textContent = text;
    return node;
  }
  function dateText(value) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('zh-CN', {month:'2-digit', day:'2-digit', hour:'2-digit',minute:'2-digit',hour12:false});
  }

  const ticket = new URLSearchParams(location.hash.slice(1)).get('ticket');
  if (location.hash) history.replaceState(null, '', location.pathname);
  let token;
  async function connect() {
    if(ticket){
      const r=await fetch('/api/redeem',{method:'POST',headers:{Authorization:'Bearer '+ticket},credentials:'omit',cache:'no-store',redirect:'error'});
      const reply=await r.json();
      if(!r.ok)throw Error(reply.error);
      token=reply.token;
      try {sessionStorage.setItem('ct.token',token)} catch {}
    }else{
      try {token=sessionStorage.getItem('ct.token')} catch {}
    }
    return poll();
  }
  const setup = $('configForm');
  const getField = name => setup.elements.namedItem(name);
  let data, current = 'queue', filter = 'all', selected, dirty = false, busy = false;
  let generation = 0, stopped = false, toastTimer, detailKey, queueKey;
  const toastNode=$('toast');
  let windowStatus,lastUnread=-1;
  function reportWindow(status) {
    if(windowStatus===status)return;
    windowStatus=status;
    window.chrome?.webview?.postMessage(status);
  }
  function toast(message, error=false) {
    const node = toastNode;
    (document.querySelector('dialog[open]') || document.body).append(node);
    node.classList.toggle('error', error);
    node.textContent = safe(message);
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { node.hidden = true; }, error ? 8500 : 3600);
  }
  function problem(message) {
    if (message) reportWindow(stopped ? 'team-stopped' : 'team-disconnected');
    $('problem').hidden = !message;
    $('problem').textContent = message || '';
    $('health').className = 'dot ' + (message ? 'warn' : 'online');
    $('healthText').textContent = stopped ? '已停止' : message ? '连接中断' : '本机已连接';
    for (const id of ['demo','new','pauseAll','probe','relaySample','relayNew','relayAuto','relayGuideStart']) $(id).disabled = !!message;
    $('relay').inert=!!message;
    $('team').inert=!!message;
  }
  async function api(body) {
    if (!token) throw new Error('缺少本机访问令牌。请使用本机启动程序重新打开控制台。');
    const response = await fetch(body ? '/api/action' : '/api/state', {
      method: body ? 'POST' : 'GET',
      headers: { Authorization:'Bearer ' + token, ...(body ? {'Content-Type':'application/json'} : {}) },
      cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(body ? 80000 : 15000),
      ...(body && {body:JSON.stringify(body)})
    });
    if (response.status === 401 || response.status === 403) throw new Error('访问令牌无效，请从本机启动程序重新打开控制台。');
    const payload = await response.json();
    if (!response.ok || payload.error || payload.ok === false) throw new Error(payload.error || '请求未完成');
    return payload;
  }
  async function refresh() {
    if (stopped) return;
    const seq = ++generation;
    try {
      const state = await api();
      if (seq !== generation) return;
      const firstLoad = !data;
      data = state;
      if (firstLoad)navigate(data.config.live&&!data.team.paired?'queue':'team');
      problem(null);
      if (firstLoad && current === 'setup' && !dirty) fillSettings();
      render();
      reportWindow('team-ready');
      const unread=Math.min(99999,data.team?.inbox?.filter(n=>!n.read).length||0);
      if(unread!==lastUnread){
        window.chrome?.webview?.postMessage('team-inbox:'+unread);
        lastUnread=unread;
      }
    } catch (error) {
      if (seq !== generation) return;
      problem(error.name === 'TypeError' ? '暂时无法访问本机服务。请确认程序仍在运行，控制台将自动重连。' : safe(error.message));
      if (!data) $('emptyTitle').textContent = '正在等待本机服务';
    }
  }
  async function act(action, args = {}, done) {
    if (busy || stopped) return;
    busy = true;
    document.body.classList.add('busy');
    const button = document.activeElement;
    button?.setAttribute('aria-busy','true');
    try {
      const result = await api({action, ...args});
      if (action === 'stop') {
        stopped = true;
        generation++;
        problem('本机服务已停止。请使用启动程序重新打开。');
        return;
      }
      if (action !== 'identify') await refresh();
      if (done) done(result);
      if (result.message) toast(result.message);
    } catch (error) {
      const unknown = error.name === 'TypeError' || error.name === 'TimeoutError';
      toast(unknown ? '无法确认操作结果。请刷新状态后再决定是否重试。' : error.message, true);
    } finally {
      button?.removeAttribute('aria-busy');
      busy = false;
      document.body.classList.remove('busy');
    }
  }
  function render() {
    const c = data.config, cli = data.codex || {}, slack = data.slack || {};
    const others = ids.filter(k=>k!==c.self);
    const relayOpen=current==='relay';
    const shared=teamView.pages.includes(current);
    $('project').textContent = relayOpen?'共享测试项目':c.project || '本地工作区';
    $('version').textContent = data.version ? 'v' + String(data.version).replace(/^v/,'') : '';
    pill(c.live ? '真实协作' : '演练模式', c.live ? 'green' : 'muted', $('mode'));
    if(relayOpen) pill('仅本机','green',$('mode'));
    $('pauseAll').hidden=relayOpen||shared;
    $('relayAutoLabel').hidden=!relayOpen;
    $('new').textContent = '';
    $('new').append(icon(c.live ? 'plus' : 'settings'), c.live ? '新建任务' : '配置协作');
    $('suspended').hidden = !c.paused || relayOpen || shared;
    $('pauseAll').replaceChildren(icon(c.paused?'play':'pause'),c.paused?'恢复本机':'暂停本机');
    $('members').replaceChildren(...ids.map(k => {
      const row = elem('div','agent');
      row.append(avatar(k),botName(k));
      if (relayOpen) row.append(elem('small',data.relay.peers[k].online?'up':'',data.relay.peers[k].online?'在线':'离线'));
      else if (k === c.self) row.append(elem('small','','本机'));
      return row;
    }));
    $('example').textContent = '用 Codex Team 给 ' + botName(others[0]) + ' 分派任务，检查存档能否正确恢复。由 ' + botName(others[1]) + ' 独立验收，附上复现步骤和结果。';
    const quota = typeof cli.remaining === 'number' ? Math.min(100, Math.max(0, cli.remaining)) : null;
    $('percent').textContent = quota == null ? '—' : Math.floor(quota) + '%';
    $('quota').value = quota || 0;
    $('quota').classList.toggle('low',quota !== null && quota <= c.minRemaining);
    const untested = !cli.detail || /^尚未检测/.test(cli.detail);
    $('codexInfo').textContent = untested ? '检测时只查询登录与额度，不运行模型。' : cli.available && cli.auth==='chatgpt' ? '已使用 ChatGPT 登录。显示各用量周期中最低的剩余比例。' : safe(cli.detail);
    pill(cli.available ? '已连接' : untested ? '待检测' : '需检查', cli.available ? 'green' : untested ? 'muted' : 'amber', $('codexState'));
    const states = {disabled:'未启用',offline:'离线',connecting:'连接中',connected:'已连接',ready:'已就绪',online:'已连接',error:'连接异常',paused:'已暂停',stopped:'已停止',idle:'空闲',reconnecting:'重连中',retrying:'重连中',disconnected:'未连接'};
    pill(c.live ? states[slack.state] || safe(slack.state) || '待连接' : '未启用',
      !c.live ? 'muted' : ['connected','ready','online'].includes(slack.state) ? 'green' : 'amber', $('slackState'));
    $('slackInfo').textContent = c.live ? safe(slack.detail || c.channelId) : '演练在本机运行，不会向 Slack 发消息。';
    $('pending').textContent = data.pending ?? 0;
    const count = data.tasks.filter(needsAction).length;
    $('badge').hidden = count === 0;
    $('badge').textContent = count;
    if (relayOpen) relayView.render(data.relay);
    teamView.render(data.team,current);
    renderQueue();
    if ($('detail').open) renderDetail();
  }
  function needsAction(t) {
    return !t.demo && ((['approval','blocked'].includes(t.status) && t.canAct !== false) || (t.status === 'question' && t.canReply));
  }
  function renderQueue() {
    if (!data) return;
    const inbox = current === 'inbox';
    $('pageName').textContent = inbox ? '待我处理' : '任务队列';
    $('subtitle').textContent = inbox ? '需要你澄清、批准或重试的任务。' : '在 Codex 里下达需求，在这里查看进展和验收记录。';
    const query = $('query').value.trim().toLowerCase();
    const tasks = data.tasks.filter(t => (!inbox || needsAction(t)) && [t.id,t.title,t.worker,t.reviewer,t.owner].join(' ').toLowerCase().includes(query));
    const groups = { all:tasks, open:tasks.filter(t=>!['passed','cancelled'].includes(t.status)), passed:tasks.filter(t=>t.status==='passed') };
    const group = groups[filter];
    $('filters').hidden = inbox;
    for (const item of all('[data-filter]')) {
      item.setAttribute('aria-pressed',String(item.dataset.filter===filter));
      item.querySelector('b').textContent = groups[item.dataset.filter].length;
    }
    $('empty').hidden = !!group.length;
    const reset = !!query || filter !== 'all';
    $('emptyTitle').textContent = reset ? '没有匹配的任务' : inbox ? '暂无待办' : '从第一次交叉验收开始';
    $('emptyCopy').textContent = reset ? '调整筛选条件，或尝试搜索其他编号。' : inbox ? '需要你决定的事项会显示在这里。' : '模拟三个 Bot 从接单到返工、复核的全过程。演练不调用模型，也不发送 Slack 消息。';
    $('emptyAction').hidden = false;
    $('emptyAction').textContent = reset ? '清除筛选' : inbox ? '查看全部任务' : '运行本机演练';
    const key = JSON.stringify(group.map(t=>[t.id,t.title,t.worker,t.reviewer,t.demo,t.status,t.updatedAt]));
    if (queueKey === key) return;
    queueKey = key;
    $('list').replaceChildren(...group.map(t => {
      const row = elem('button','task');
      row.dataset.id = t.id;
      const intro = elem('div','summary');
      const labels = elem('div','tags');
      if (t.demo) labels.append(pill('模拟','violet'));
      labels.append(elem('code','',t.id));
      const route = elem('div','route');
      route.append(avatar(t.worker), botName(t.worker) + ' 执行',icon('arrow'),avatar(t.reviewer), botName(t.reviewer) + ' 验收');
      intro.append(labels,elem('strong','',safe(t.title)),route);
      const tail = elem('div','tail');
      tail.append(pill(...(status[t.status] || [safe(t.status)])),elem('small','',dateText(t.updatedAt)));
      row.append(intro,tail);
      return row;
    }));
  }
  function showTask(id) {
    if (!data.tasks.some(t=>t.id===id)) return;
    selected = id;
    $('response').value = '';
    detailKey = '';
    renderDetail();
    $('detail').showModal();
    $('detail').scrollTop = 0;
  }
  function renderDetail() {
    const task = data.tasks.find(t=>t.id===selected);
    if (!task) return $('detail').close();
    const key = JSON.stringify([task,data.config.self]);
    if (key === detailKey) return;
    detailKey = key;
    const {id,title,criteria,owner,worker,reviewer,round,ref,events,demo,project} = task;
    const mine = owner === data.config.self;
    $('taskId').textContent = id;
    const tags = elem('div','tags');
    if (demo) tags.append(pill('本机模拟 · 未调用真实 Bot','violet'));
    tags.append(pill(...(status[task.status] || [safe(task.status)])), elem('small','', '第 ' + (round || 1) + ' 轮'));
    if (project) tags.append(elem('small','',safe(project)));
    const path = elem('div','team');
    for (const [k,v] of [['发起',owner],['执行',worker],['验收',reviewer]]) {
      const box = elem('div');
      box.append(elem('small','',k), elem('strong','',botName(v)));
      path.append(box);
    }
    $('taskBody').replaceChildren(tags,elem('h2','',safe(title)),path,elem('h3','','验收标准'),elem('p','bodycopy',safe(criteria)));
    if (ref) $('taskBody').append(elem('h3','','交付版本'),elem('code','ref',demo?'模拟版本 r'+round+' · 无真实 Git 提交':safe(ref)));
    const controls = $('taskActions');
    controls.replaceChildren();
    const add = (action, label, cls='') => {
      const btn = elem('button',cls,label);
      btn.dataset.action = action;
      controls.append(btn);
    };
    add('export','导出任务记录');
    $('answer').hidden = demo || !mine || task.status !== 'question' || !task.canReply;
    if (!demo && !['passed','cancelled'].includes(task.status)) {
      if (task.canAct !== false && task.status === 'approval') add('approve','批准执行','primary');
      if (task.canAct !== false && task.status === 'blocked') add('retry','重试','primary');
      if (mine) {
        if (task.status === 'paused') add('resume','继续','primary');
        else add('pause','暂停任务');
        add('cancel','取消任务','danger');
      }
    }
    $('log').replaceChildren(...(events || []).map(e => {
      const event = elem('article','event');
      const head = elem('div','eventhead');
      const type = String(e.type || '').toLowerCase();
      head.append(avatar(e.from),elem('strong','',botName(e.from)));
      if (e.to && e.to!==e.from) head.append(icon('arrow'),botName(e.to));
      head.append(elem('small','',eventNames[type] || type), elem('time','',dateText(e.at)));
      event.append(head,elem('p','bodycopy',safe(e.text)));
      if (e.evidence) {
        const details = elem('details');
        details.append(elem('summary','','查看证据'),elem('pre','',safe(e.evidence)));
        event.append(details);
      }
      return event;
    }));
  }

  const settingNames = ['self','project','repo','teamId','channelId','instructions','notifyThread','minRemaining'];
  const flags = ['autoAccept','autoPush','allowWrite','live'];
  const secrets = ['botToken','appToken'];
  function fillSettings() {
    const c = data.config;
    $('roster').value='';
    for (const key of settingNames) getField(key).value = String(c[key] ?? (key==='minRemaining' ? 10 : ''));
    for (const key of ids) getField(key).value = c.peers?.[key] || '';
    for (const key of flags) getField(key).checked = !!c[key];
    for (const key of secrets) {
      const has = key==='botToken' ? c.hasBotToken : c.hasAppToken;
      getField(key).placeholder = has ? '已保存，留空保留' : key==='botToken' ? 'xoxb-…' : 'xapp-…';
      getField(key).value = '';
    }
    dirty = false;
  }
  setup.addEventListener('input', () => {dirty = true;});
  setup.onsubmit = event => {
    event.preventDefault();
    const config = {peers:{}};
    for (const key of settingNames) config[key] = getField(key).value.trim();
    config.minRemaining = Number(config.minRemaining);
    for (const key of ids) config.peers[key] = getField(key).value.trim();
    for (const key of flags) config[key] = getField(key).checked;
    for (const key of secrets) if (getField(key).value.trim()) config[key] = getField(key).value.trim();
    if (config.autoPush && !config.allowWrite) return toast('启用自动推送前，请先确认允许独立工作树写入。', true);
    const extra = [];
    if (config.live) {
      extra.push('将以 ' + botName(config.self) + ' 的身份向 Slack 频道 ' + config.channelId + ' 发送任务并接收协作消息。');
      if (config.autoAccept) extra.push('自动接受已配置成员的任务，消耗本机 Codex 额度。');
      if (config.allowWrite) extra.push('允许写入独立工作树。');
      if (config.autoPush) extra.push('自动将任务分支推送到项目的 origin 远程仓库。');
    }
    if (extra.length && !confirm(extra.join('\n') + '\n\n确认保存并启用？')) return;
    act('save',{config},() => {fillSettings();toast('本机设置已保存');});
  };
  $('revert').onclick = () => fillSettings();
  $('copyRoster').onclick = async () => {
    try {
      const fields=Object.fromEntries(['project','teamId','channelId',...ids].map(k=>[k,getField(k).value]));
      const text=JSON.stringify(teamFields(fields));
      $('roster').value=text;
      try {await navigator.clipboard.writeText(text);toast('已复制项目代号和五个 ID，不含令牌');}
      catch {$('roster').select();toast('请手动复制选中的团队信息');}
    }catch(err){toast(err.message,true);}
  };
  $('applyRoster').onclick = () => {
    try {
      const fields=readRoster($('roster').value);
      if (!confirm('请核对团队信息，确认后仅填入表单。\n'+fields.project+' · '+fields.teamId+' / '+fields.channelId+'\n'+ids.map(k=>botName(k)+'  '+fields[k]).join('\n')))return;
      for (const [k,v] of Object.entries(fields)) getField(k).value=v;
      dirty=true;
      toast('已填入。请核对本机身份、仓库与权限，再保存设置。');
    }catch(err){toast(err.message,true);}
  };
  $('identify').onclick = () => {
    const identity = getField('self').value;
    act('identify',{botToken:getField('botToken').value.trim()}, result => {
      if (!result.teamId || !result.botId) return toast('没有识别到工作区或 Bot ID',true);
      getField('teamId').value = result.teamId;
      getField(identity).value = result.botId;
      dirty = true;
      toast('已填入工作区和 ' + botName(identity) + ' 的 Bot ID，请核对后保存');
    });
  };
  function navigate(next) {
    if (!data) return;
    if (dirty && current === 'setup' && next!==current) {
      if (!confirm('离开会丢弃未保存的设置。确定离开？')) return;
      fillSettings();
    }
    if (next==='setup' && next!==current) fillSettings();
    current = next;
    for (const button of all('[data-nav]')) button.classList.toggle('selected', button.dataset.nav===next);
    $('dashboard').hidden = next==='setup'||next==='relay'||teamView.pages.includes(next);
    $('team').hidden=!teamView.pages.includes(next);
    $('relay').hidden = next!=='relay';
    $('setup').hidden = next!=='setup';
    $('query').value = '';
    filter = 'all';
    render();
    window.scrollTo(0,0);
  }
  const relayView=createRelayView({$,elem,icon,pill,avatar,botName,dateText,act,toast,ids});
  const teamView=createTeamView({$,elem,icon,pill,avatar,botName,dateText,api,refresh,navigate,toast,ids});
  all('[data-nav]').forEach(button => button.onclick = () => navigate(button.dataset.nav));
  all('[data-filter]').forEach(button => button.onclick = () => {filter = button.dataset.filter;renderQueue();});
  $('list').onclick = event => {
    const row = event.target.closest('[data-id]');
    if (row) showTask(row.dataset.id);
  };
  $('query').oninput = renderQueue;
  $('goSettings').onclick = () => navigate('setup');
  $('probe').onclick = () => act('probe',{},() => toast('已刷新 Codex 状态'));
  $('pauseAll').onclick = () => act(data.config.paused ? 'resumeAll':'pauseAll');
  $('stop').onclick = () => {if (confirm('确认停止本机服务？任务处理和 Slack 连接将中断。')) act('stop');};
  $('copy').onclick = async () => {
    try {await navigator.clipboard.writeText($('example').textContent);toast('指令已复制');}
    catch {toast('请选中示例指令手动复制',true);}
  };
  const present = result => {
    navigate('queue');
    const id = result.id || data.tasks[0]?.id;
    if (id) showTask(id);
  };
  $('demo').onclick = () => act('demo',{},present);
  $('emptyAction').onclick = () => {
    if ($('query').value || filter!=='all') {$('query').value='';filter='all';renderQueue();}
    else if (current==='inbox') navigate('queue');
    else $('demo').click();
  };
  const compose = $('composeForm');
  const worker = compose.elements.namedItem('worker'), reviewer = compose.elements.namedItem('reviewer');
  function filterReviewers() {
    for (const opt of reviewer.options) opt.disabled = opt.value===worker.value;
    if (reviewer.value===worker.value) reviewer.value = ids.find(id=>id!==worker.value);
  }
  worker.onchange = filterReviewers;
  $('new').onclick = () => {
    if (!data.config.live) return navigate('setup');
    for (const select of [worker,reviewer]) select.replaceChildren(...ids.map(id => new Option(botName(id), id)));
    const others = ids.filter(id=>id!==data.config.self);
    worker.value=others[0];
    reviewer.value=others[1];
    filterReviewers();
    $('compose').showModal();
  };
  compose.onsubmit = event => {
    event.preventDefault();
    if (!data.config.live) return toast('真实协作已关闭，请检查本机设置',true);
    const params = Object.fromEntries(new FormData(compose));
    act('create',params,result => {$('compose').close();compose.reset();present(result);});
  };
  $('answer').onsubmit = event => {
    event.preventDefault();
    act('reply',{id:selected,text:$('response').value.trim()},() => {$('response').value='';toast('已提交回复');});
  };
  $('taskActions').onclick = event => {
    const action = event.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    if (action === 'export') {
      const task = data.tasks.find(t=>t.id===selected);
      if (!task) return;
      const {id,title,criteria,project,owner,worker,reviewer,status,round,demo,base,ref,events,createdAt,updatedAt}=task;
      const record = {id,title,criteria,project,owner,worker,reviewer,status,round,demo,base,ref,events,createdAt,updatedAt};
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(record,null,2)],{type:'application/json'}));
      link.download = 'CodexTeam-' + (demo?'demo-':'') + id + '.json';
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      return;
    }
    const prompts = {cancel:'确认取消此任务？已完成的文件变更不会自动撤销。', approve:'确认批准本机执行此任务？将使用本机 Codex 额度。',retry:'请确认已处理阻塞原因。继续重试此任务？'};
    if (!prompts[action] || confirm(prompts[action])) act(action,{id:selected});
  };
  all('[data-close]').forEach(button => button.onclick = () => button.closest('dialog').close());
  window.addEventListener('beforeunload',event => {
    if (dirty && !stopped) {event.preventDefault();event.returnValue='';}
  });
  async function poll() {
    if (!busy) await refresh();
    if (!stopped && token) setTimeout(poll,document.hidden ? 10000 : 3000);
  }
  connect().catch(err=>problem(err.message||'连接失败，请重新运行 CodexTeam.exe'));
})();
