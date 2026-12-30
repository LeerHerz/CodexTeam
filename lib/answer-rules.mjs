// Only exact, owner-reviewed question/answer pairs in a dedicated fenced
// block may be used. Regular repository text and notes are never interpreted.
import {randomUUID} from 'node:crypto';
import {workflow} from './git.mjs';
import {sharedText,requireState as must} from './board.mjs';
export function answerRules(repo){
  const {digest,rules}=workflow(repo);
  const fragments=[...rules.matchAll(/^```codex-team-answers[ \t]*\n([\s\S]*?)^```[ \t]*$/gm)];
  must(fragments.length===1,'请在 WORKFLOW.md 提供一个 codex-team-answers 公开问答区');
  let data;
  try{data=JSON.parse(fragments[0][1]);}catch{must(false,'项目公开问答区不是有效 JSON');}
  must(Array.isArray(data)&&data.length>0&&data.length<=12,'公开问答应包含 1–12 条规则');
  const entries=data.map(x=>({question:sharedText(x?.question,180,'公开问题'),answer:sharedText(x?.answer,360,'公开答复')}));
  must(new Set(entries.map(r=>r.question)).size===entries.length,'公开问答有重复问题，请由项目负责人核对');
  return {digest,entries};
}
export function lookup(task,self,policy,bundle){
  if(!policy.autoReply||policy.paused||!bundle?.digest||policy.rulePin!==bundle.digest||task.workflow!==bundle.digest||
    task.owner!==self||task.status!=='question'||task.limit||task.turns<1||task.turns>2||
    ![task.worker,task.reviewer].every(member=>member===self||policy.trusted.includes(member)))return null;
  return bundle.entries.find(r=>r.question===task.reason)?.answer||null;
}
export async function clarify(agent){
  if(!agent.policy.autoReply||agent.policy.paused||!agent.connected||agent.outbox.length)return;
  const waiting=agent.cache.filter(t=>t.status==='question'&&t.owner===agent.self&&!t.limit&&t.turns<=2);
  if(!waiting.length)return;
  return agent.exclusive(async()=>{
    if(!agent.connected||!agent.policy.autoReply||agent.outbox.length)return;
    let bundle;
    try{bundle=answerRules(agent.policy.repo);}catch{return;}
    for(const job of waiting){
      const answer=lookup(job,agent.self,agent.policy,bundle);
      if(!answer)continue;
      // Do not queue consent-dependent answers for future transmission. A
      // lost acknowledgement is recovered by the next authenticated sync.
      const command={action:'reply',id:job.id,project:agent.project,version:job.version,text:answer,
        eventId:randomUUID(),rule:bundle.digest};
      await agent.request('send',{command});
      await agent.flush(true);
      break;
    }
  });
}
