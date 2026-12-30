import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { probeCodex, runCodex } from '../lib/codex.mjs';

// All model and account traffic in this file goes to a fake executable on stdio.
const fake = String.raw`
  const {createInterface} = require('node:readline')
  const send = x => console.log(JSON.stringify(x))
  const request = JSON.parse(process.argv[1])
  if(request.crash) {
    console.error('must-not-escape')
    process.exit(6)
  } else if(request.hang) {
    setInterval(()=>{},2000)
  } else if(request.probe) {
    const api = createInterface({input:process.stdin})
    api.on('line', text=>{
      const {id,method,params} = JSON.parse(text)
      if(method==='initialized')return
      if(method==='initialize')send({id,result:{}})
      else if(method==='account/read' && params.refreshToken===false)
        send({id,result:{account:request.account}})
      else if(method==='account/rateLimits/read'){
        send({method:'account/updated',params:{}})
        send(request.rpcError ? {id,error:{message:'must-not-escape'}} : {id,result:request.limits})
      }else process.exit(3)
    })
  } else {
    let task=''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', x=>task+=x)
    process.stdin.on('end',()=>{
      if(!task.includes('任务示例') || !task.includes('650'))process.exit(4)
      send({type:'turn.started'})
      for (const [command,exit_code] of [['"C:\\Program Files\\pwsh.exe" -c something 123',0],['npm test --verbose',1],['must-not-escape',1]]) {
        send({type:'item.completed',item:{type:'command_execution',command,exit_code,aggregated_output:'must-not-escape'}})
      }
      send({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(request.result)}})
      send({type:request.failed?'turn.failed':'turn.completed'})
    })
  }
`;

const ok = { verdict: 'done', summary: '完成', evidence: '运行检查', question: '' };
const normal = { limitId: 'codex', primary: { usedPercent: 12, resetsAt: 1893456000 }, secondary: { usedPercent: 70, resetsAt: 1893456010 } };
function fixture(t) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-team-test-'));
  fs.mkdirSync(path.join(cwd, '.git'));
  const args = { cwd, prompt: '任务示例', minRemaining: 10, timeoutMs: 5000 };
  const spec = { account: { type: 'chatgpt' }, limits: { rateLimitsByLimitId: { codex: normal } }, result: ok };
  const logs = [];
  const original = cp.spawn;
  const previous = {};
  for (const [name, value] of Object.entries({ CODEX_APP_RUNTIME_CLI_PATH: process.execPath, OPENAI_API_KEY: 'test', CODEX_API_KEY: 'test', OPENAI_BASE_URL: 'test', SLACK_BOT_TOKEN: 'test', CODEX_THREAD_ID: 'test' })) {
    previous[name] = process.env[name];
    process.env[name] = value;
  }
  t.after(async () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    fs.rmdirSync(path.join(cwd, '.git'));
    for(let i=0;;i++){
      try{fs.rmdirSync(cwd);break;}
      catch(e){
        if(e.code!=='EBUSY'||i>=8)throw e;
        await new Promise(resolve=>setTimeout(resolve,80));
      }
    }
  });
  t.mock.method(cp, 'spawn', (_bin, argv, options) => {
    const probe = argv[0] === 'app-server';
    const filename = !probe && argv[argv.indexOf('--output-schema')+1];
    const schema = filename && JSON.parse(fs.readFileSync(filename,'utf8'));
    logs.push({ argv, options, schema, filename });
    const child = original(process.execPath, ['-e', fake, JSON.stringify({ ...spec, probe, hang: spec.hangExec && !probe, crash: spec.crashExec && !probe })], options);
    if (!probe) spec.onExec?.();
    return child;
  });
  return { args, spec, logs };
}

test('probe reads the narrowest ChatGPT window and never forces sign in', async t => {
  const { logs } = fixture(t);
  const info = await probeCodex();
  assert.equal(info.available, true);
  assert.equal(info.auth, 'chatgpt');
  assert.equal(info.remaining, 30);
  assert.equal(info.resetAt, '2030-01-01T00:00:10.000Z');
  assert.ok(!logs[0].argv.join(' ').includes('forced'));
});

test('refuse missing auth, API key and other providers without launching exec', async t => {
  const { args, spec, logs } = fixture(t);
  for (const account of [null, {type:'apiKey'}, {type:'amazonBedrock'}]) {
    spec.account = account;
    await assert.rejects(runCodex(args), { code: 'AUTH' });
  }
  assert.ok(logs.every(entry => !entry.schema));
});

test('rate limits unavailable, stale bucket type, low, malformed or exhausted gate every task', async t => {
  const { args, spec, logs } = fixture(t);
  for (const rateLimits of [null, {}, { ...normal, limitId:'other' }, { ...normal, rateLimitReachedType:'usageLimit' },
    { primary:{usedPercent:90} }, { primary:{usedPercent:-1} }, { ...normal, secondary:{usedPercent:'bad'} }]) {
    spec.limits = { rateLimits };
    await assert.rejects(runCodex(args), { code: 'QUOTA' });
  }
  spec.rpcError = true;
  await assert.rejects(runCodex(args), e => e.code === 'QUOTA' && !e.message.includes('must-not-escape'));
  assert.ok(logs.every(entry => !entry.schema));
});

test('private isolated exec, structured results, no leaked credentials or command arguments', async t => {
  const { args, logs } = fixture(t);
  for (const write of [true,false]) {
    const data = await runCodex({ ...args, write });
    assert.deepEqual(data, { ...ok, checks: [{ name:'pwsh.exe',exitCode:0 },{ name:'npm',exitCode:1 },{ name:'command',exitCode:1 }] });
    const { argv, options, schema, filename } = logs.at(-1);
    for (const flag of ['--ignore-user-config','--no-daemon','--ephemeral','--no-subagents','--no-read-memories',
      'approval_policy="never"','model_provider="openai"','forced_login_method="chatgpt"']) assert.ok(argv.includes(flag));
    assert.ok(!argv.join(' ').includes('任务示例'));
    assert.ok(!argv.includes('--trust'));
    assert.equal(argv[argv.indexOf('--sandbox')+1],write?'workspace-write':'read-only');
    assert.equal(schema.additionalProperties,false);
    assert.equal(fs.existsSync(filename), false);
    assert.equal(options.shell, false);
    assert.equal(options.cwd,args.cwd);
    for (const {options: {env}} of logs) {
      for (const key of ['OPENAI_API_KEY','CODEX_API_KEY','OPENAI_BASE_URL','SLACK_BOT_TOKEN','CODEX_THREAD_ID']) assert.equal(env[key],undefined);
    }
  }
});

test('malformed, incomplete, untrusted or credential-bearing results fail closed', async t => {
  const { args, spec } = fixture(t);
  for (const invalid of [{...ok,extra:1},{...ok,verdict:'maybe'}, {...ok,verdict:'pass',evidence:''},
    {...ok,verdict:'question'}, {...ok,summary:'字'.repeat(651)}, {...ok,summary:'Bearer must-not-escape'}]) {
    spec.result = invalid;
    await assert.rejects(runCodex(args), e => e.code==='RESULT' && !e.message.includes('must-not-escape'));
  }
  spec.result = ok;
  spec.failed = true;
  await assert.rejects(runCodex(args), {code:'RESULT'});
  spec.crashExec = true;
  await assert.rejects(runCodex(args), e => e.code==='CODEX' && !e.message.includes('must-not-escape'));
});

test('abort and hard timeout never retry model execution', async t => {
  const { args, spec, logs } = fixture(t);
  const controller = new AbortController();
  spec.hangExec = true;
  spec.onExec = () => setTimeout(()=>controller.abort(), 50);
  await assert.rejects(runCodex({...args,signal:controller.signal}), {code:'ABORTED'});
  delete spec.onExec;
  await assert.rejects(runCodex({...args,timeoutMs:1000}), {code:'TIMEOUT'});
  assert.equal(logs.filter(event=>event.schema).length,2);
});
