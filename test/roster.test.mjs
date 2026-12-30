import test from 'node:test';
import assert from 'node:assert/strict';
import {teamFields,readRoster} from '../web/roster.js';
const fields={project:'游戏_01',teamId:'T123',channelId:'C123',alpha:'B001',bravo:'B002',charlie:'B003'};
test('roster exchange only transfers team IDs and the project',()=>{
  const text=JSON.stringify(teamFields({...fields,repo:'private',instructions:'private',self:'bravo',botToken:'secret',appToken:'secret',autoAccept:true,live:true,autoPush:true}));
  assert.deepEqual(readRoster(text),fields);
  assert.throws(()=>teamFields({...fields,project:'xoxb-fake-token'}));
});
test('roster rejects unexpected settings, malformed IDs and duplicate identities',()=>{
  for(const delta of [{allowWrite:true},{botToken:'secret'},{teamId:'A123'},{alpha:'U001'},{charlie:'B002'},{bravo:''},{channelId:'D00'},{project:'not valid'}]){
    assert.throws(()=>readRoster(JSON.stringify({...fields,...delta})));
  }
  for(const text of ['null','[]','{',' '.repeat(1030)+JSON.stringify(fields)])assert.throws(()=>readRoster(text));
});
