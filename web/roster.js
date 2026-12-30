const keys=['project','teamId','channelId','alpha','bravo','charlie'];
export function teamFields(input) {
  const values=Object.fromEntries(keys.map(k=>[k,typeof input?.[k]==='string'?input[k].trim():'']));
  if(!/^[\p{L}\d_-]{1,48}$/u.test(values.project)||/(?:xox[a-z]-|xapp-|sk-)/i.test(values.project))
    throw Error('请填写不含凭据的项目代号');
  if(!/^T[A-Z0-9]{2,30}$/.test(values.teamId)||!/^([CG])[A-Z0-9]{2,30}$/.test(values.channelId))
    throw Error('请检查工作区和私人频道 ID');
  const bots=[values.alpha,values.bravo,values.charlie];
  if(new Set(bots).size!==3||!bots.every(v=>/^B[A-Z0-9]{2,30}$/.test(v)))
    throw Error('请填写三位成员互不相同的 Bot ID');
  return values;
}
export function readRoster(text){
  let raw;
  try {if(typeof text==='string'&&text.length<=1024)raw=JSON.parse(text)}catch{}
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).some(k=>!keys.includes(k)))
    throw Error('只接受由 Codex Team 复制的团队信息，请勿粘贴令牌或额外设置');
  return teamFields(raw);
}
