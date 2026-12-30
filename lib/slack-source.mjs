// Legacy 1.0 delivery is a message source. It alone owns Slack configuration,
// catch-up readiness and backoff. The local relay never consumes its outbox.
import { createSlack,verifySlack } from './slack.mjs';
import { verifyRepo } from './git.mjs';
import { sanitize } from './store.mjs';

export const slackScope=c=>JSON.stringify([c.self,c.project,c.repo,c.teamId,c.channelId,c.peers]);
export const identifiedBot=botToken=>verifySlack({botToken});
export function slackKeys(raw,previous) {
  const keys={...previous};
  for (const k of ['botToken','appToken']) if(raw[k]) {
    if(typeof raw[k]!=='string'||raw[k].length>500||!(k==='botToken'?/^xoxb-[\w-]+$/:/^xapp-[\w-]+$/).test(raw[k].trim()))
      throw Error('Slack 令牌格式不正确');
    keys[k]=raw[k].trim();
  }
  return keys;
}
export async function validateSlackSource(c,keys,dir) {
  if (!c.live) return;
  c.repo=await verifyRepo(c.repo,dir,c.autoPush);
  const config={...c,...keys};
  createSlack({config,onMessage:()=>{}});
  await verifySlack(config);
}
export class SlackSource {
  constructor(db,config,keys,receive,factory=createSlack) {
    this.kind='slack';
    this.db=db;
    this.cooldown=0;
    this.closed=false;
    this.status={state:config.live?'connecting':'stopped',detail:config.live?'正在连接 Slack':'真实协作已关闭'};
    this.deliveryError='';
    if(!config.live) return;
    if(!/^[\p{L}\d_-]{1,48}$/u.test(config.project)) throw Error('请检查 Slack 项目代号');
    const cursor='cursor:'+slackScope(config);
    this.adapter=factory({config:{...config,...keys},onStatus:s=>{this.status=s;},
      getCursor:()=>db.get(cursor,''),setCursor:ts=>db.set(cursor,ts),onMessage:receive});
  }
  get ready() { return !this.closed && !!this.adapter && this.status.state==='online'; }
  get state() { return this.deliveryError?{state:'retrying',detail:this.deliveryError}:this.status; }
  start(){ this.adapter?.start(); }
  stop(){ this.closed=true; this.adapter?.stop(); }
  pump() {
    if (!this.ready || this.sending || Date.now()<this.cooldown) return;
    const row=this.db.head();
    if (!row || row.due>Date.now()) return;
    this.sending=this.adapter.send(row.body).then(()=>{
      if (!this.closed) this.db.sent(row.id);
      this.deliveryError='';
      this.cooldown=Date.now()+1120;
    }).catch(e=>{
      if(this.closed)return;
      this.db.defer(row.id,Math.max(e.retryAfterMs||0,Math.min(90000,1500*2**Math.min(6,row.attempts))));
      this.deliveryError='已保留待发消息，将自动重试。'+sanitize(e.message);
    }).finally(()=>this.sending=null);
  }
}
