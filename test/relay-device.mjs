// Separate node process per device. No account data, service or network involved.
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { LocalBoard } from '../lib/board.mjs';
import { SharedClient } from '../lib/shared-client.mjs';
import { simulate,sample } from '../lib/relay-lab.mjs';

const [root,self,device]=process.argv.slice(2);
const shared=new Store(join(root,'shared'));
const local=new Store(join(root,device));
const board=new LocalBoard(shared);
const source=board.session(self,device);
const client=new SharedClient(local,source,{
  policy:{enabled:true,autoAccept:true},
  probe:async()=>({auth:'chatgpt',available:true,remaining:80}),
  runner:async(t,signal)=>{
    local.set('calls',local.get('calls',0)+1);
    return simulate(t,signal);
  }
});
process.on('message',async op=>{
  try {
    if (op==='stop') {local.close();shared.close();process.disconnect();return;}
    if (op==='create') client.command('create',sample);
    const ran=op==='tick'?await client.tick():false;
    client.sync();
    process.send({rows:client.snapshot(),calls:local.get('calls',0),ran});
  } catch(e) { process.send({error:e.message}); }
});
process.send({ready:true});
