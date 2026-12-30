import {Store,members} from './store.mjs';
import {Engine} from './engine.mjs';

// Real router and separate databases. Only the Codex worker and the network are simulated.
export async function demo(db,self){
  const [worker,reviewer]=members.filter(x=>x!==self);
  const peers={};
  const fake=async t=>{
    const ref=String(t.round).repeat(40),base='a'.repeat(40);
    if(t.stage==='build')return {verdict:'done',summary:t.round===1?'完成签到与奖励发放。':'为领奖操作增加幂等控制。',evidence:'模拟提交 r'+t.round+'，包含签到记录和奖励清单。',ref,base};
    return t.round===1?{verdict:'fail',summary:'重复请求导致重复发奖。',evidence:'模拟连续点击两次，宝箱 +2，预期 +1。',ref,base,checked:true}:
      {verdict:'pass',summary:'模拟复测通过，交付待主人查看。',evidence:'模拟重复点击、跨天、重启恢复均符合预期。',ref,base,checked:true};
  };
  try{
    for(const k of members)peers[k]=new Engine(new Store(':memory:'),{self:k,project:'演练',autoAccept:true,live:true},fake,{demo:true});
    const owner=peers[self];
    const id=owner.create({title:'每日签到 · 连续七天领取宝箱',criteria:'同一天只能领取一次；连续七天奖励一个宝箱；重新登录保留进度。',worker,reviewer});
    for(let i=0;i<20;i++){
      let busy=false;
      for(const p of Object.values(peers)){
        if(await p.tick())busy=true;
        for(let msg;(msg=p.db.head());){
          peers[msg.body.to].receive(msg.body);p.db.sent(msg.id);busy=true;
        }
      }
      if(!busy)break;
    }
    const t=owner.db.task(id);
    if(t.status!=='passed'||t.round!==2||!t.events.some(e=>e.type==='fail'))throw Error('演练未通过');
    db.save(t);return id;
  }finally{for(const p of Object.values(peers))p.db.close()}
}
