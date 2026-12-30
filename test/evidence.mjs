// Optional, allow-listed facts from synthetic fixtures only. Do not dump
// environment variables, transport envelopes, the local journal or any grant.
export function record(t,rows,observation={}) {
  if (process.env.CODEX_TEAM_TEST_EVIDENCE!=='1') return;
  const tasks=rows.map(({id,revision,version,stage,status,round,owner,worker,reviewer,dependencies,
    waitingFor,base,ref,events,attempts})=>({
    id,revision,version,stage,status,round,owner,worker,reviewer,dependencies,waitingFor,base,ref,
    events:events.map(({at,type,from,round,revision,ref,checks})=>({at,type,from,round,revision,ref,checks})),
    attempts:attempts.map(({member,device,round,stage,outcome,authorization})=>({member,device,round,stage,outcome,authorization}))
  }));
  t.diagnostic('CT_EVIDENCE '+JSON.stringify({name:t.name,tasks,observation}));
}
