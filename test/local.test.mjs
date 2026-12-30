import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { createInterface } from 'node:readline';
import { mkdtempDisposableSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { record } from './evidence.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function unusedPort() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
}

// Each fixture owns its processes, port, session, database, and empty Codex
// home. Never inherit provider credentials or the user's Codex Team directory.
async function fixture(t) {
  const scratch = mkdtempDisposableSync(join(tmpdir(), 'codex-team-local-'));
  const home = join(scratch.path, '演练 workspace');
  const codexHome = join(scratch.path, 'codex');
  mkdirSync(codexHome);
  const sessionFile = join(home, 'session.json');
  const children = new Set();
  const port = await unusedPort();
  const env = {
    CODEX_TEAM_HOME: home, CODEX_HOME: codexHome, CODEX_TEAM_PORT: String(port),
    HOME: scratch.path, USERPROFILE: scratch.path, LOCALAPPDATA: scratch.path,
    TEMP: scratch.path, TMP: scratch.path, SystemRoot: process.env.SystemRoot
  };
  function launch(name) {
    const child = spawn(process.execPath, [join(root, name)], {
      cwd: scratch.path, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
    });
    children.add(child);
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', chunk => { diagnostics += chunk; });
    const closed = once(child, 'close').then(([code]) => {
      children.delete(child);
      return code;
    });
    const lines = createInterface({input: child.stdout, crlfDelay: Infinity})[Symbol.asyncIterator]();
    const read = async () => {
      const {done, value} = await lines.next();
      assert.equal(done, false, name + ' closed before replying. ' + diagnostics.slice(0, 250));
      return value;
    };
    return {child, read, closed};
  }
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode != null || child.signalCode != null) continue;
      const closed = once(child, 'close');
      child.kill();
      await closed;
    }
    scratch.remove();
  });
  let token, server;
  async function start() {
    server = launch('server.mjs');
    assert.match(await server.read(), /loopback only/);
    const session = JSON.parse(readFileSync(sessionFile, 'utf8'));
    assert.equal(session.pid, server.child.pid);
    assert.equal(session.port, port);
    assert.match(session.token, /^[a-f0-9]{64}$/);
    token = session.token;
  }
  function http(path, {body, headers={}, auth=token}={}) {
    return new Promise((resolve, reject) => {
      const data = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body);
      const req = request({
        host: '127.0.0.1', port, path, agent:false,
        method: data == null ? 'GET' : 'POST',
        headers: {
          ...(auth && {authorization: 'Bearer ' + auth}),
          ...(data != null && {'content-type':'application/json'}), ...headers
        },
        signal: AbortSignal.timeout(6000)
      }, response => {
        let text = '';
        response.setEncoding('utf8').on('data', part => {text += part;});
        response.on('error', reject);
        response.on('end', () => resolve({
          status: response.statusCode, headers: response.headers, text,
          json: () => JSON.parse(text)
        }));
      });
      req.on('error', reject);
      req.end(data);
    });
  }
  const act = (body, options={}) => http('/api/action', {body, ...options});
  const state = async () => {
    const response = await http('/api/state');
    assert.equal(response.status, 200);
    assert.ok(!response.text.includes(token), 'session token must never appear in application state');
    return response.json();
  };
  async function stop() {
    const response = await act({action:'stop'});
    assert.equal(response.status, 200);
    assert.equal(await server.closed, 0);
    assert.equal(existsSync(sessionFile), false);
  }
  async function mcp() {
    const {child, read, closed} = launch('mcp.mjs');
    let seq = 0;
    function write(packet) {
      child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...packet}) + '\n');
    }
    async function rpc(method, params={}) {
      write({id:++seq, method, params});
      const raw = await read();
      assert.ok(!raw.includes(token), 'MCP responses must not expose the HTTP token');
      const packet = JSON.parse(raw);
      assert.equal(packet.id, seq);
      assert.equal(packet.jsonrpc, '2.0');
      assert.equal(packet.error, undefined);
      return packet.result;
    }
    const init = await rpc('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name:'fixture', version:'1'}
    });
    assert.equal(init.protocolVersion, '2025-06-18');
    assert.equal(init.serverInfo.name, 'codex_team');
    write({method: 'notifications/initialized'});
    return {
      rpc,
      async call(name, args={}, denied=false) {
        const reply = await rpc('tools/call', {name, arguments:args});
        assert.equal(!!reply.isError, denied, name + ' unexpectedly ' + (denied ? 'allowed' : 'rejected'));
        const content = reply.content[0];
        assert.equal(content.type, 'text');
        return denied ? content.text : JSON.parse(content.text);
      },
      async close() {
        child.stdin.end();
        assert.equal(await closed, 0);
      }
    };
  }
  await start();
  return {start, stop, http, state, act, mcp, origin:'http://127.0.0.1:' + port, get token() {return token;}};
}

test('local HTTP protects state and mutations and serves token-free assets', {timeout:30000}, async t => {
  const app = await fixture(t);
  for (const path of ['/', '/app.js', '/style.css','/roster.js']) {
    const asset = await app.http(path, {auth:null});
    assert.equal(asset.status, 200);
    assert.equal(asset.headers['cache-control'], 'no-store');
    assert.match(asset.headers['content-security-policy'], /frame-ancestors 'none'/);
    assert.ok(!asset.text.includes(app.token));
  }
  assert.equal((await app.http('/api/state', {auth:null})).status, 401);
  assert.equal((await app.http('/api/state', {auth:'0'.repeat(64)})).status, 401);
  assert.equal((await app.act({action:'pauseAll'}, {auth:null})).status, 401);
  for (const headers of [{host:'localhost:1'}, {origin:'https://example.invalid'}, {'sec-fetch-site':'cross-site'}]) {
    assert.equal((await app.act({action:'pauseAll'}, {headers})).status, 403);
  }
  assert.equal((await app.http('/api/state', {headers:{origin:app.origin}})).status, 200);
  assert.equal((await app.http('/unknown')).status, 404);
  assert.equal((await app.act('{')).status, 400);
  assert.equal((await app.act({action:'pauseAll'}, {headers:{'content-type':'text/plain'}})).status, 415);
  assert.equal((await app.act({action:'save', config:{instructions:'x'.repeat(33000)}})).status, 413);
  const state = await app.state();
  assert.equal(state.config.paused, false);
  assert.equal(state.config.live, false);
  assert.equal(state.tasks.length, 0);
  await app.stop();
});

test('one-use launch ticket can be redeemed only on this computer and cannot directly access tasks',async t=>{
  const app=await fixture(t);
  const {ticket}=(await app.act({action:'ticket'})).json();
  assert.notEqual(ticket,app.token);
  assert.equal((await app.http('/api/state',{auth:ticket})).status,401);
  const redeem = headers=>app.http('/api/redeem',{body:'',auth:ticket,headers});
  assert.equal((await redeem({origin:'https://example.invalid'})).status,403);
  assert.equal((await redeem()).json().token,app.token);
  assert.equal((await redeem()).status,401);
  await app.stop();
});

test('MCP stdio routes a local simulation, limits tools and prevents settings escalation', {timeout:30000}, async t => {
  const app = await fixture(t);
  const hidden = 'private-test-instruction';
  assert.equal((await app.act({action:'save',config:{project:'game_team', self:'bravo',instructions:hidden}})).status, 200);
  const client = await app.mcp();
  const tools = (await client.rpc('tools/list')).tools;
  assert.ok(tools.every(tool => tool.inputSchema.additionalProperties === false));
  assert.ok(!tools.some(tool => /save|config|identify|stop/.test(tool.name)));
  const status = await client.call('team_status');
  assert.equal(status.self, 'bravo');
  assert.equal(status.live, false);
  assert.ok(!JSON.stringify(status).includes(hidden));
  const task = await client.call('team_demo');
  assert.equal(task.demo, true);
  assert.equal(task.owner, status.self);
  assert.notEqual(task.worker, task.reviewer);
  assert.equal(task.status, 'passed');
  const inbox=await client.call('team_inbox');
  assert.deepEqual(inbox.needsOwner,[]);
  assert.deepEqual(inbox.latestAccepted,[]);
  assert.ok(!JSON.stringify(inbox).includes(hidden));
  assert.equal(task.round, 2);
  assert.ok(task.events.some(event => event.type === 'fail'));
  assert.ok(task.events.some(event => event.type === 'pass'));
  const {id} = task;
  assert.equal((await client.call('team_get', {id})).id, id);
  assert.equal((await client.call('team_wait', {id,seconds:1})).status, 'passed');
  assert.deepEqual((await client.call('team_list', {status:'passed'})).map(t => t.id), [id]);
  assert.deepEqual(await client.call('team_list', {status:'approval'}), []);
  await client.call('team_save', {config:{live:true}}, true);
  await client.call('team_control', {id, action:'save'}, true);
  await client.call('team_control', {id, action:'stop'}, true);
  await client.call('team_demo', {action:'save', config:{live:true}}, true);
  await client.call('team_control', {id,action:'cancel'}, true);
  await client.call('team_dispatch', {title:'offline',criteria:'no real work',worker:'alpha',reviewer:'charlie'}, true);
  const state = await app.state();
  assert.equal(state.config.live, false);
  assert.equal(state.config.instructions, hidden);
  assert.equal(state.tasks.length, 1);
  assert.equal(state.tasks[0].status, 'passed');
  assert.equal(state.pending, 0);
  await client.close();
  await app.stop();
});

test('saved settings, local pause, and task evidence survive restart, old HTTP session expires', {timeout:30000}, async t => {
  const app = await fixture(t);
  const config = {project:'存档-验收', self:'charlie',minRemaining:25, instructions:'核对测试证据'};
  assert.equal((await app.act({action:'save',config})).status, 200);
  for (const bad of [{self:'unknown'}, {minRemaining:5}, {autoPush:true,allowWrite:false}, {notifyThread:'invalid'}]) {
    assert.equal((await app.act({action:'save',config:bad})).status, 400);
  }
  const before = await app.mcp();
  const task = await before.call('team_demo');
  assert.equal((await before.call('team_pause_local', {paused:true})).ok, true);
  await before.close();
  const old = app.token;
  await app.stop();
  await app.start();
  assert.ok(old !== app.token);
  assert.equal((await app.http('/api/state', {auth:old})).status, 401);
  const state = await app.state();
  for (const [k,v] of Object.entries(config)) assert.equal(state.config[k], v);
  assert.equal(state.config.paused,true);
  assert.equal(state.config.live,false);
  assert.equal(state.tasks.length,1);
  const after = await app.mcp();
  assert.deepEqual((await after.call('team_get', {id:task.id})).events, task.events);
  assert.equal((await after.call('team_pause_local', {paused:false})).ok, true);
  assert.equal((await app.state()).config.paused,false);
  await after.close();
  await app.stop();
});

test('A01 · stdio MCP operates a complete relay without Slack settings, messages or inbox changes',async t=>{
  const app=await fixture(t), client=await app.mcp();
  const call=client.call;
  const initial=await app.state();
  assert.equal(initial.relay.tasks.length,0);
  const sample=await call('team_relay_demo');
  assert.equal(sample.status,'passed');
  assert.equal(sample.round,2);
  assert.equal(sample.demo,true);
  assert.equal(sample.walkthrough[0].type,'offline');
  assert.equal(sample.walkthrough.at(-1).type,'online');
  const args={member:'alpha',title:'演练问答',criteria:'说明切换日期规则',worker:'bravo',reviewer:'charlie',scenario:'clarify',dependencies:[sample.id]};
  await call('team_relay_dispatch',{...args,live:true},true);
  await call('team_relay_dispatch',{...args,dependencies:['bad']},true);
  await call('team_relay_dispatch',{...args,dependencies:[sample.id,sample.id]},true);
  const task=await call('team_relay_dispatch',args);
  const {id}=task;
  assert.equal(task.approval,true);
  const control=(member,op,version,other={},denied=false)=>call('team_relay_control',{id,member,op,version,...other},denied);
  await control('alpha','device',task.version,{},true);
  await control('bravo','approve',task.version);
  const q=await control('bravo','step',task.version);
  assert.equal(q.status,'question');
  await control('bravo','step',task.version,{},true);
  assert.deepEqual((await call('team_relay_list')).peers.alpha.inbox.decisions,[id]);
  const r=await control('alpha','reply',q.version,{text:'UTC 零点'});
  await control('bravo','approve',r.version);
  const job=await control('bravo','step',r.version);
  await control('charlie','approve',job.version);
  const reviewed=await control('charlie','step',job.version);
  assert.equal(reviewed.status,'passed');
  const updated=await call('team_relay_revise',{id,version:reviewed.version,member:'alpha',criteria:'修订后的标准'});
  assert.equal(updated.revision,2);
  assert.equal(updated.ref,'');
  const final=await call('team_relay_get',{id});
  assert.ok(final.events.some(e=>e.type==='reply'&&e.text.includes('UTC')));
  const tree=await call('team_relay_dependencies');
  assert.equal(tree.dependencies.length,2);
  assert.deepEqual(tree.waitingFor,[tree.outcome.art]);
  assert.deepEqual((await call('team_inbox')).latestAccepted,[]);
  assert.deepEqual(await call('team_list'),[]);
  const state=await app.state();
  assert.deepEqual(state.config,initial.config);
  assert.equal(state.pending,0);
  assert.equal(state.slack.state,'stopped');
  assert.equal(state.codex.auth,'unknown');
  assert.doesNotMatch(JSON.stringify(state.relay),/"secret"|"grant"|"lease"/);
  record(t,[sample,final,tree],{notice:'MCP stdio',live:state.config.live,realTasks:state.tasks.length});
  await client.close();
  await app.stop();
});
