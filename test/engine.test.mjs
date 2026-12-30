import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Engine, view } from '../lib/engine.mjs'
import { Store, members } from '../lib/store.mjs'

const spec = { title:'发奖测试', criteria:'同一账号不可重复领取', worker:'bravo', reviewer:'charlie' }
const artifact = job => ({ verdict:'done', ref:String(job.round).repeat(40), base:'a'.repeat(40),
  summary:'已完成变更', evidence:'模拟构建通过' })
const audit = job => ({ verdict:'pass', checked:true, ref:job.ref, base:job.base,
  summary:'独立验收已完成', evidence:'模拟测试 8/8' })
const run = job => job.stage === 'build' ? artifact(job) : audit(job)
const question = { verdict:'question', summary:'无明确规则', question:'跨天时间是什么？' }

// One real SQLite store per person. Only transport, Codex and external builds are fake.
function fixture(t, { runner = run, manual = [] } = {}) {
  const agents = {}, calls = [], notices = []
  for (const self of members) {
    const db = new Store(':memory:')
    t.after(() => db.close())
    const c = { self, project:'private-test', live:true, autoAccept:!manual.includes(self) }
    const start = () => new Engine(db, c, async (job, signal) => {
      calls.push({ self, job, signal })
      return runner(job, signal, self)
    }, { notify: j => notices.push([self, j.status]) })
    agents[self] = { db, start, engine:start() }
  }
  const task = (who, id) => agents[who].db.task(id)
  const take = who => {
    const db = agents[who].db
    const row = db.head()
    assert.ok(row, 'missing outbound message from ' + who)
    db.sent(row.id)
    return row.body
  }
  const receive = e => agents[e.to].engine.receive(e)
  function flush() {
    let count = 0
    for (let changed = true; changed;) {
      changed = false
      for (const who of members) {
        while (agents[who].db.pending()) {
          assert.ok(++count <= 80, 'unexpected message feedback loop')
          receive(take(who))
          changed = true
        }
      }
    }
    return count
  }
  async function drain() {
    for (let pass = 0; pass < 30; pass++) {
      let work = flush() > 0
      for (const who of members) if (await agents[who].engine.tick()) work = true
      if (!work) return
    }
    assert.fail('workflow did not go idle')
  }
  return { agents, calls, notices, task, take, receive, flush, drain,
    alpha:agents.alpha.engine, bravo:agents.bravo.engine, charlie:agents.charlie.engine }
}

test('Engine rejects local and incoming self-review, wrong projects and modified role assignments', t => {
  const { alpha, bravo, take, receive } = fixture(t)
  assert.throws(() => alpha.create({...spec, reviewer:'bravo'}), /不同/)
  assert.throws(() => alpha.create({...spec, worker:'alpha', reviewer:'alpha'}), /不同/)
  assert.equal(alpha.db.pending(), 0)
  const id = alpha.create(spec)
  const e = take('alpha')
  for (const p of [{reviewer:'bravo'}, {project:'other'}, {owner:'charlie'}, {stage:'clarify'}, {round:5}]) {
    assert.equal(receive({...e,id:randomUUID(),payload:{...e.payload,...p}}), false)
  }
  assert.equal(bravo.db.task(id), null)
  assert.equal(receive(e), true)
  assert.equal(receive(e), false)
  assert.equal(receive({...e,id:randomUUID(),payload:{...e.payload,seq:4,criteria:'不再验收'}}), false)
  assert.equal(bravo.db.task(id).criteria, spec.criteria)
  assert.equal(bravo.db.task(id).events.length, 1)
})

for (const owner of members) {
  test('Engine permits every independent worker/reviewer pairing, owner ' + owner, async t => {
    const { agents, calls, task, drain } = fixture(t)
    for (const worker of members) for (const reviewer of members) {
      if (worker === reviewer) continue
      const before = calls.length
      const id = agents[owner].engine.create({...spec, worker, reviewer})
      await drain()
      const runs = calls.slice(before)
      assert.deepEqual(runs.map(c => [c.self, c.job.stage]), [[worker,'build'],[reviewer,'review']])
      assert.equal(runs[1].job.ref, '1'.repeat(40))
      assert.equal(runs[1].job.base, 'a'.repeat(40))
      for (const who of new Set([owner, worker, reviewer])) {
        assert.equal(task(who, id).status, 'passed')
        assert.equal(task(who, id).ref, runs[1].job.ref)
        assert.equal(agents[who].db.pending(), 0)
      }
    }
    assert.equal(calls.length, 12)
  })
}

test('Engine waits for both local approvals and rejects approval by a different member', async t => {
  const { alpha, bravo, charlie, calls, task, drain, notices } = fixture(t,{ manual:['bravo','charlie'] })
  const id = alpha.create(spec)
  await drain()
  assert.equal(calls.length, 0)
  assert.equal(task('alpha',id).status, 'approval')
  assert.equal(view(task('alpha',id),'alpha').canAct, false)
  assert.equal(view(task('bravo',id),'bravo').canAct, true)
  assert.throws(() => alpha.action('approve',id))
  assert.throws(() => bravo.action('cancel',id))
  bravo.action('approve',id)
  assert.throws(() => bravo.action('approve',id))
  await drain()
  assert.deepEqual(calls.map(c => c.self), ['bravo'])
  assert.equal(task('charlie',id).status, 'approval')
  charlie.action('approve',id)
  await drain()
  assert.equal(task('alpha',id).status, 'passed')
  assert.deepEqual(notices.filter(x => x[1] === 'approval'), [['bravo','approval'],['charlie','approval']])
})

test('pause or cancel retracts only matching undelivered jobs, even during network backoff', async t => {
  const { alpha, task, drain, calls }=fixture(t)
  const a=alpha.create(spec), b=alpha.create(spec), c=alpha.create(spec)
  alpha.db.defer(alpha.db.head().id,60_000)
  alpha.action('cancel',a)
  alpha.action('pause',b)
  assert.equal(alpha.db.head().body.taskId,c)
  await drain()
  assert.deepEqual(calls.map(x=>x.job.id),[c,c])
  assert.equal(task('alpha',a).status,'cancelled')
  assert.equal(task('alpha',b).status,'paused')
  alpha.action('resume',b)
  await drain()
  assert.equal(task('alpha',b).status,'passed')
  assert.deepEqual(calls.map(x=>x.job.id),[c,c,b,b])
})

test('Engine cancels an active local runner, ignores late output and cannot resume a terminal task', async t => {
  const gate = Promise.withResolvers()
  const { alpha, bravo, calls, flush, task } = fixture(t,{runner:() => gate.promise})
  const id = alpha.create(spec)
  flush()
  const running = bravo.tick()
  assert.equal(calls.length,1)
  assert.equal(await bravo.tick(),false)
  alpha.action('cancel', id)
  flush()
  assert.equal(calls[0].signal.aborted, true)
  gate.resolve(artifact(calls[0].job))
  await running
  flush()
  assert.equal(task('alpha',id).status, 'cancelled')
  assert.equal(task('bravo',id).status, 'cancelled')
  assert.equal(task('bravo',id).ref, '')
  assert.throws(() => alpha.action('resume',id))
  assert.equal(await bravo.tick(),false)
})

test('Engine pause, resume and delayed messages cannot attach results to a new assignment', async t => {
  const { alpha, bravo, take, task, receive, flush, drain, calls } = fixture(t)
  const id = alpha.create(spec)
  const original = take('alpha')
  receive(original)
  await bravo.tick()
  const progress = take('bravo'), result = take('bravo')
  assert.equal(progress.type,'progress')
  assert.equal(result.type,'result')
  alpha.action('pause',id)
  flush()
  assert.equal(task('bravo',id).status,'paused')
  assert.equal(receive(progress),false)
  assert.equal(await bravo.tick(),false)
  alpha.action('resume',id)
  flush()
  assert.equal(receive({...original,id:randomUUID()}),false)
  assert.equal(receive(result),false)
  assert.equal(receive({...result,from:'charlie',id:randomUUID(),payload:{...result.payload,seq:task('alpha',id).seq}}),false)
  assert.equal(task('alpha',id).ref,'')
  await drain()
  assert.equal(task('alpha',id).status,'passed')
  assert.equal(receive({...progress,id:randomUUID()}), false)
  assert.equal(receive({...result,id:randomUUID()}), false)
  assert.deepEqual(calls.map(c => c.self),['bravo','bravo','charlie'])
})

test('Engine cancellation received before assignment is durable and blocks even a later forged replay', async t => {
  const { alpha, agents, take, receive, flush, drain, calls } = fixture(t)
  const id = alpha.create(spec)
  const original = take('alpha')
  alpha.action('cancel',id)
  flush()
  agents.bravo.engine = agents.bravo.start()
  assert.equal(receive(original), false)
  assert.equal(receive({...original, id:randomUUID(), payload:{...original.payload,seq:42}}), false)
  await drain()
  assert.equal(calls.length, 0)
  assert.equal(agents.bravo.db.task(id)?.job ?? false, false)
})

test('Engine out-of-order pause protects an unseen job until a newer valid resume arrives', async t => {
  const { alpha, take, receive, flush, drain, calls, task } = fixture(t)
  const id = alpha.create(spec)
  const original = take('alpha')
  alpha.action('pause',id)
  flush()
  assert.equal(receive(original),false)
  await drain()
  assert.equal(calls.length,0)
  alpha.action('resume',id)
  await drain()
  assert.equal(task('alpha',id).status,'passed')
  assert.deepEqual(calls.map(c => c.self),['bravo','charlie'])
})

test('Engine late participant adopts the final round in a newer owner state', t => {
  const { alpha, take, receive, task } = fixture(t)
  const id = alpha.create(spec)
  const e = take('alpha')
  assert.equal(receive(e),true)
  const payload = { project:e.payload.project,seq:8,status:'passed',round:3,ref:'f'.repeat(40),text:'第三轮通过' }
  assert.equal(receive({...e,id:randomUUID(),type:'state',payload}),true)
  assert.equal(task('bravo',id).status,'passed')
  assert.equal(task('bravo',id).round,3)
})

test('Engine asks owner Bot for existing rules, escalates uncertainty, and accepts only owner reply', async t => {
  const { alpha, bravo, drain, calls, task, notices } = fixture(t,{runner:job => {
    if (job.stage === 'clarify') return question
    if (job.stage === 'build' && !job.context.includes('凌晨五点')) return question
    return run(job)
  }})
  const id = alpha.create(spec)
  await drain()
  assert.deepEqual(calls.map(c => [c.self,c.job.stage]), [['bravo','build'],['alpha','clarify']])
  assert.equal(task('alpha',id).status,'question')
  assert.equal(view(task('alpha',id),'alpha').canReply,true)
  assert.equal(view(task('bravo',id),'bravo').canReply,false)
  assert.ok(notices.some(([who,s]) => who==='alpha' && s==='question'))
  assert.throws(() => bravo.action('reply',id,'擅自决定'))
  assert.throws(() => alpha.action('reply',id,'  '))
  alpha.action('pause',id)
  alpha.action('resume',id)
  assert.equal(task('alpha',id).status,'question')
  alpha.action('reply',id,'凌晨五点')
  await drain()
  assert.match(calls[2].job.context,/凌晨五点/)
  assert.equal(task('alpha',id).status,'passed')
  assert.equal(task('alpha',id).criteria,spec.criteria)
})

test('Engine automated clarification is bounded to two attempts and does not fabricate a pass', async t => {
  const { alpha, task, calls, drain } = fixture(t,{runner:job =>
    job.stage === 'clarify' ? {verdict:'done',summary:'依据已有文档回复'} : question
  })
  const id = alpha.create(spec)
  await drain()
  assert.deepEqual(calls.map(c => c.job.stage), ['build','clarify','build','clarify','build'])
  assert.match(calls[2].job.context,/依据已有文档回复/)
  assert.equal(task('alpha',id).status,'question')
  assert.equal(task('alpha',id).round,1)
})

test('Engine performs at most three automated reworks after the original build', async t => {
  const { alpha, drain, task, calls } = fixture(t,{runner:job =>
    job.stage === 'build' ? artifact(job) : {...audit(job), verdict:'fail', summary:'重复发奖'}
  })
  const id = alpha.create(spec)
  await drain()
  await drain()
  assert.deepEqual(calls.map(c => c.job.round), [1,1,2,2,3,3,4,4])
  assert.deepEqual(calls.filter(c=>c.job.stage==='review').map(c=>c.job.ref), [1,2,3,4].map(n=>String(n).repeat(40)))
  for (const who of members) {
    assert.equal(task(who,id).status, 'question')
    assert.equal(task(who,id).job, false)
  }
  assert.match(task('alpha',id).query,/三次返工/)
})

test('Engine refuses a review for the wrong commit, absent evidence or skipped checks', async t => {
  for (const invalid of [{ref:'f'.repeat(40)}, {base:'d'.repeat(40)}, {checked:false}, {evidence:''}]) {
    const { alpha, task, drain } = fixture(t,{runner:job =>
      job.stage === 'build' ? artifact(job) : {...audit(job), ...invalid}
    })
    const id = alpha.create(spec)
    await drain()
    assert.equal(task('alpha',id).status,'question')
    assert.ok(!task('alpha',id).events.some(e=>e.type==='passed'))
  }
})

test('Engine restart quarantines an interrupted job until the local owner explicitly retries it', async t => {
  const { alpha, agents, task, drain, calls, receive, take } = fixture(t)
  const id = alpha.create(spec)
  const inbound = take('alpha')
  assert.equal(receive(inbound), true)
  const peer = agents.bravo
  // Simulate process loss immediately after the "running" transaction was committed.
  peer.db.save({...peer.db.task(id),running:true,status:'working'})
  peer.engine = peer.start()
  assert.equal(task('bravo',id).status,'blocked')
  assert.equal(task('bravo',id).running,false)
  assert.equal(view(task('bravo',id),'bravo').canAct,true)
  assert.equal(receive(inbound),false)
  assert.equal(receive({...inbound,id:randomUUID()}),false)
  await drain()
  assert.equal(calls.length,0)
  peer.engine.action('retry',id)
  await drain()
  assert.deepEqual(calls.map(c=>c.self),['bravo','charlie'])
  assert.equal(task('alpha',id).status,'passed')
})
