import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { createSlack, verifySlack } from '../lib/slack.mjs'
import { Engine } from '../lib/engine.mjs'
import { Store } from '../lib/store.mjs'

const peers = { alpha: 'B1111', bravo: 'B2222', charlie: 'B3333' }
const cfg = (self = 'alpha', opts = {}) => ({
  self, teamId:'T12345', channelId:'C12345', botToken:'xoxb-fake-'+self,
  appToken:'xapp-fake-'+self, peers, ...opts
})
const ts = i => '1798200000.' + String(i).padStart(6, '0')
const task = (opts = {}) => ({
  id: randomUUID(), from:'alpha', to:'bravo', at:new Date().toISOString(),
  type:'assign', taskId:'T-ABC123DEF456', payload:{ text:'检查断线重连、<>、&、emoji 🙌 与 @channel' }, ...opts
})

async function until(fn, timeout = 4000) {
  const end = Date.now() + timeout
  while (!fn()) {
    if (Date.now() > end) throw new Error('test timeout')
    await sleep(12)
  }
}

// The only HTTP and WebSocket implementations used in these tests are in-memory fakes.
function mockSlack() {
  const messages = [], methods = [], sockets = []
  const mock = {
    messages, methods, sockets, channel: { id:'C12345', is_private:true, is_member:true },
    fetch: async (url, opts) => {
      const method = url.split('/').pop()
      const post = method === 'chat.postMessage'
      const req = post ? JSON.parse(opts.body) : Object.fromEntries(opts.body)
      const who = opts.headers.Authorization.split('-').pop()
      methods.push({ method, who, req })
      if (mock.before) {
        const response = mock.before(method, req)
        if (response) return response
      }
      switch (method) {
        case 'auth.test':
          return Response.json({ ok:true, team_id:'T12345', bot_id:peers[who] })
        case 'conversations.info':
          return Response.json({ ok:true, channel:mock.channel })
        case 'apps.connections.open':
          return Response.json({ ok:true, url:mock.url || 'wss://wss-test.slack.com/link/?ticket=fake' })
        case 'chat.postMessage': {
          const m = { type:'message', subtype:'bot_message', ts:ts(messages.length+1), team:'T12345', bot_id:peers[who], ...req }
          messages.push(m)
          return Response.json({ ok:true, ts:m.ts, channel:m.channel })
        }
        case 'conversations.history': {
          const rows = messages.filter(m => !req.oldest || m.ts > req.oldest).filter(m => !req.latest || m.ts < req.latest).reverse()
          const limit = Math.min(mock.pageSize || 100, Number(req.limit))
          return Response.json({ ok:true, has_more:rows.length > limit, messages:rows.slice(0,limit) })
        }
        default: throw new Error('Unexpected request')
      }
    },
    WebSocket: class Socket extends EventTarget {
      acks = []
      constructor() {
        super()
        sockets.push(this)
        queueMicrotask(() => this.emit({ type:'hello' }))
      }
      emit(packet) { this.dispatchEvent(new MessageEvent('message', { data:JSON.stringify(packet) })) }
      notify(event, team_id = 'T12345') {
        this.emit({ type:'events_api', envelope_id:'received', payload:{type:'event_callback', team_id, event} })
      }
      close() { this.closed = true; this.dispatchEvent(new Event('close')) }
      send(s) { this.acks.push(JSON.parse(s)) }
    }
  }
  return mock
}

function client(t, io, self = 'alpha', more = {}) {
  const messages = [], status = []
  let cursor = ''
  const c = createSlack({ config:cfg(self), io, onMessage:e => messages.push(e), onStatus:s => status.push(s),
    getCursor:() => cursor, setCursor:v => { cursor = v }, ...more })
  t.after(() => c.stop())
  c.start()
  return { ...c, status, messages, cursor:() => cursor, ready:() => until(() => status.some(s => s.state === 'online')) }
}

test('read-only verification accepts token before peer exchange and blocks mismatched identities', async () => {
  const io = mockSlack()
  assert.deepEqual(await verifySlack({botToken:cfg().botToken}, io), { teamId:'T12345', botId:'B1111', channelId:'' })
  assert.equal((await verifySlack(cfg(), io)).channelId, 'C12345')
  assert.ok(io.methods.every(m => ['auth.test', 'conversations.info', 'conversations.history'].includes(m.method)))
  await assert.rejects(verifySlack(cfg('alpha',{teamId:'T9988'}), io), /工作区/)
  await assert.rejects(verifySlack(cfg('alpha',{botToken:cfg('bravo').botToken}), io), /不匹配/)
  for (const bad of [{is_private:false},{is_member:false},{is_ext_shared:true},{is_archived:true},{is_mpim:true}]) {
    const changed = mockSlack()
    Object.assign(changed.channel, bad)
    await assert.rejects(verifySlack(cfg(), changed), /私人频道/)
  }
  assert.throws(() => createSlack({config:cfg('alpha',{peers:{...peers,alpha:peers.bravo}})}), /互不相同/)
})

test('channel messages round-trip through Socket Mode hints, duplicate delivery is idempotent', async t => {
  const io = mockSlack()
  const a = client(t, io)
  await a.ready()
  const b = client(t, io, 'bravo')
  await b.ready()
  const event = task()
  assert.deepEqual(await a.send(event), {ts:ts(1)})
  const m = io.messages[0]
  assert.equal(m.mrkdwn, false)
  assert.equal(m.unfurl_links, false)
  assert.ok(!m.text.includes('@channel'))
  const socket = io.sockets[1]
  socket.notify(m,'T000')
  socket.notify({...m,channel:'C000'})
  socket.notify({...m,bot_id:'B000'})
  await sleep(360)
  assert.deepEqual(b.messages,[])
  socket.notify(m)
  socket.notify(m)
  assert.equal(b.status.at(-1).state,'connecting')
  assert.equal(socket.acks.length,5)
  await until(() => b.cursor() === ts(1))
  assert.equal(b.status.at(-1).state,'online')
  assert.deepEqual(b.messages,[event])
  io.messages.push({...m,ts:ts(2)})
  socket.notify(io.messages.at(-1))
  await until(() => b.cursor() === ts(2))
  assert.deepEqual(b.messages,[event])
})

test('history paging rejects spoofing, channel edits, replies, self and unknown senders', async t => {
  const io = mockSlack()
  const a = client(t,io)
  const event = task()
  await a.send(event)
  a.stop()
  const sent = io.messages.pop()
  const invalid = [
    {team:'T000'}, {source_team:'T000'}, {bot_profile:{id:peers.alpha,team_id:'T000'}},
    {channel:'C000'}, {bot_id:'B000'}, {bot_id:peers.bravo}, {bot_id:peers.charlie},
    {hidden:true}, {type:'app_mention'}, {subtype:'message_changed'}, {edited:{}},
    {text:'message'}, {text:sent.text.replace('alpha','charlie')}, {thread_ts:ts(2000)}, {text:sent.text.slice(0,-3)}
  ]
  io.messages.push(...invalid.map((x,i) => ({...sent,...x,ts:ts(i+1)})))
  io.messages.push({...sent,subtype:undefined,ts:ts(50)})
  io.messages.push({...sent,ts:ts(51)})
  const c = client(t,io,'charlie')
  const event2 = task({from:'charlie'})
  await c.send(event2)
  c.stop()
  io.messages.at(-1).ts = ts(52)
  io.pageSize = 3
  const b = client(t,io,'bravo')
  await b.ready()
  assert.deepEqual(b.messages,[event,event2])
  assert.equal(b.cursor(),ts(52))
  b.stop()
  let cursor = ts(52)
  const restart = client(t,io,'bravo',{getCursor:()=>cursor,setCursor:v=>{cursor=v}})
  await restart.ready()
  assert.deepEqual(restart.messages,[])
})

test('long interop messages survive chunking; huge or invalid payloads cannot post', async t => {
  const io = mockSlack()
  const a = client(t,io)
  const long = task({payload:{note:randomBytes(19600).toString('base64')}})
  await a.send(long)
  const sent = io.messages[0]
  assert.ok(sent.text.length < 3800)
  assert.ok(sent.blocks.every(b => b.text.text.length <= 2800 && b.text.type === 'plain_text'))
  const b = client(t,io,'bravo')
  await b.ready()
  assert.deepEqual(b.messages,[long])
  for (const e of [task({payload:{note:'长'.repeat(10000)}}),task({to:'alpha'}),task({from:'charlie'}),task({type:'@everyone'}),task({at:'bad'})]) {
    await assert.rejects(a.send(e))
  }
  assert.equal(io.messages.length,1)
})

test('429 cooldown spans subsequent requests and no credential appears in errors', async t => {
  const io = mockSlack()
  const a = client(t,io)
  await a.ready()
  io.before = m => m === 'chat.postMessage' ? new Response('',{ status:429, headers:{'Retry-After':'11'} }) : null
  await assert.rejects(a.send(task()), e => e.retryAfterMs === 11000)
  await sleep(1100)
  await assert.rejects(a.send(task()), e => e.retryAfterMs > 0)
  assert.equal(io.methods.filter(m => m.method === 'chat.postMessage').length,1)
  io.before = () => Response.json({ok:false,error:'xoxb-private'})
  await assert.rejects(verifySlack(cfg(), io),e => !e.message.includes('xoxb'))
  io.before = () => { throw new Error('xoxb-private') }
  await assert.rejects(verifySlack(cfg(), io),e => !e.message.includes('xoxb'))
})

test('disconnect recovers messages; callback failures never skip or expose the failed event', async t => {
  const io = mockSlack()
  const a = client(t,io)
  await a.ready()
  let fail = true
  const result = []
  const b = client(t,io,'bravo',{onMessage:async e => {
    if (fail) throw new Error('xoxb-private')
    result.push(e)
  }})
  await b.ready()
  io.sockets[1].close()
  const message = task()
  await a.send(message)
  await until(() => b.status.some(s => s.detail.includes('本地接收任务失败')))
  assert.equal(io.sockets.length,3)
  assert.equal(b.cursor(),'')
  assert.ok(!JSON.stringify(b.status).includes('xoxb-private'))
  fail = false
  io.sockets[2].notify(io.messages[0])
  await until(() => b.cursor() === ts(1))
  assert.deepEqual(result,[message])
  b.stop()
  assert.equal(io.sockets[2].closed,true)
  await assert.rejects(b.send(task({from:'bravo',to:'alpha'})),/尚未启动/)
})

test('does not open a websocket outside Slack', async t => {
  const io = mockSlack()
  io.url = 'wss://example.org/a?ticket=private'
  const a = client(t,io)
  await until(() => a.status.some(s => s.state === 'retrying'))
  assert.equal(io.sockets.length,0)
  assert.ok(!JSON.stringify(a.status).includes('ticket'))
})

test('three independent stores round-trip assign, evidence, rework and pass over simulated Slack', async t => {
  const io = mockSlack()
  const tasks = []
  const team = Object.keys(peers).map(self => {
    const db = new Store(':memory:')
    t.after(() => db.close())
    const config = { ...cfg(self), project:'fake', live:true, autoAccept:true }
    const engine = new Engine(db, config, async job => {
      tasks.push([self, job.stage, job.round])
      if (job.stage === 'build') return {
        verdict:'done', summary:'示例交付', evidence:'编译通过', base:'a'.repeat(40),
        ref:(job.round === 1 ? 'b' : 'c').repeat(40)
      }
      return { verdict:job.round === 1 ? 'fail' : 'pass', checked:true,
        evidence:'工作区模拟复测', summary:'本地模拟结果', ref:job.ref, base:job.base }
    })
    return { self, db, engine }
  })
  const id = team[0].engine.create({
    worker:'bravo', reviewer:'charlie', title:'离线复验', criteria:'记录每轮交付结果。'.repeat(145)
  })
  for (let round = 0; round < 20; round++) {
    for (const { self, db, engine } of team) {
      // Re-create the link each turn, so only the DB cursor and outbox survive.
      const link = client(t, io, self, {
        onMessage:e => engine.receive(e),
        getCursor:() => db.get('ts',''), setCursor:v => db.set('ts',v)
      })
      await link.ready()
      await engine.tick()
      const outgoing = db.head()
      if (outgoing) {
        await link.send(outgoing.body)
        db.sent(outgoing.id)
      }
      link.stop()
    }
    if (team.every(m => m.db.task(id)?.status === 'passed' && !m.db.pending())) break
  }
  assert.deepEqual(tasks, [
    ['bravo', 'build', 1], ['charlie', 'review', 1], ['bravo', 'build', 2], ['charlie', 'review', 2]
  ])
  for (const peer of team) {
    assert.equal(peer.db.task(id)?.status, 'passed')
    assert.equal(peer.db.task(id)?.ref, 'c'.repeat(40))
    assert.equal(peer.db.pending(), 0)
  }
})
