import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { join, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, realpathSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { Store, defaults } from '../lib/store.mjs';
import { makeRunner, verifyRepo } from '../lib/git.mjs';

const git = (cwd, ...args) => execFileSync('git', [
  '-c','core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
  '-c','user.name=Local fixture','-c','user.email=fixture@example.invalid',
  '-c','commit.gpgSign=false', ...args,
], { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
const head = repo => git(repo, 'rev-parse', 'HEAD');
const branch = (id, round) => 'refs/heads/codex-team/' + id + '/r' + round;
const read = cwd => readFileSync(join(cwd, 'score.txt'), 'utf8').trim();
const write = (cwd, text) => writeFileSync(join(cwd, 'score.txt'), text + '\n');
const delivered = { verdict: 'done', summary: '修改完成', evidence: '已核对数值', question: '' };
const task = {
  id:'T-ABCDEF012345', project:'game', owner:'alpha', worker:'bravo', reviewer:'charlie',
  stage:'build', title:'开局分数', criteria:'分数为 42', round:1, base:'', ref:'', context:'',
};

// Two real clones, a file-only bare origin, two real SQLite stores. Only the model is simulated.
test('isolated Git delivery, independent review and recovery', { timeout: 120000 }, async t => {
  const tmp = realpathSync(tmpdir());
  const root = mkdtempSync(join(tmp, 'codex-team-git-'));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete process.env[key];
  process.env.GIT_ALLOW_PROTOCOL = 'file';
  process.env.GIT_CONFIG_GLOBAL = join(root, 'empty.config');
  process.env.GIT_CONFIG_NOSYSTEM = '1';
  process.env.HOME = root;
  const stores = new Set();
  function open(who) {
    const store = new Store(join(root, who + '-data'));
    stores.add(store);
    return store;
  }
  t.after(async () => {
    for (const store of stores) store.close();
    for (const key of Object.keys(process.env)) if (/^GIT_/i.test(key) || key === 'HOME') delete process.env[key];
    for (const [key,value] of Object.entries(env)) if (/^GIT_/i.test(key) || key === 'HOME') process.env[key] = value;
    const target = realpathSync(root);
    assert.equal(dirname(target), tmp);
    assert.equal(target, root);
    assert.match(basename(target), /^codex-team-git-[\w-]{6}$/);
    await rm(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
    assert.equal(existsSync(target),false);
  });
  const bare = join(root, 'origin.git'), worker = join(root, '独立 A'), reviewer = join(root, '独立 B');
  git(root, 'init', '--bare', '--initial-branch=main', bare);
  git(root, 'init', '--initial-branch=main', worker);
  write(worker, '0');
  git(worker, 'add', '--', 'score.txt');
  git(worker, 'commit', '-m', 'Initial');
  git(worker, 'remote', 'add', 'origin', bare);
  git(worker, 'push', 'origin', 'main');
  git(root, 'clone', '--no-local', bare, reviewer);
  const initial = head(worker);
  write(worker, 'private draft');
  write(reviewer, 'another draft');
  const cfg = { ...defaults(), project: task.project, self: task.worker, repo: worker, allowWrite: true, autoPush: true };
  const other = { ...cfg, self: task.reviewer, repo: reviewer };
  let a = open('worker');
  const b = open('reviewer');
  const signal = new AbortController().signal;
  assert.equal(await verifyRepo(worker, a.dir, true), realpathSync(worker));
  await assert.rejects(verifyRepo(worker, worker, true));

  await t.test('two rounds use exact detached commits, actual independent command fails then passes', async () => {
    const dirs = new Set();
    let ref = '', base = '';
    for (const round of [1, 2]) {
      const request = { ...task, round, ref, base };
      const build = makeRunner(a, cfg, async job => {
        assert.equal(job.write, true);
        assert.equal(head(job.cwd), ref || initial);
        assert.notEqual(job.cwd, worker);
        assert.equal(git(job.cwd, 'branch','--show-current'), '');
        assert.equal(read(job.cwd), round === 1 ? '0' : '41');
        dirs.add(job.cwd);
        write(job.cwd, round === 1 ? '41' : '42');
        return delivered;
      });
      const result = await build(request, signal);
      assert.equal(result.verdict, 'done');
      assert.equal(result.base, initial);
      assert.notEqual(result.ref, ref);
      assert.equal(git(bare, 'rev-parse', branch(task.id, round)), result.ref);
      assert.throws(() => git(reviewer, 'cat-file', '-e', result.ref));
      ({ ref, base } = result);
      const review = makeRunner(b, other, async job => {
        assert.equal(job.write, false);
        assert.equal(head(job.cwd), ref);
        assert.notEqual(job.cwd, reviewer);
        assert.ok(job.prompt.includes(ref));
        dirs.add(job.cwd);
        const check = spawnSync(process.execPath, ['-e',
          'process.exitCode = require("node:fs").readFileSync("score.txt", "utf8").trim() === "42" ? 0 : 1'],
          { cwd: job.cwd, windowsHide: true });
        assert.equal(check.status, round === 1 ? 1 : 0);
        return { verdict: check.status === 0 ? 'pass' : 'fail', summary:'核对得分', evidence:'实测得分 ' + read(job.cwd),
          checks: [{ name:'node', exitCode:check.status }] };
      });
      const report = await review({ ...request, stage:'review', ref, base }, signal);
      assert.equal(report.verdict, round === 1 ? 'fail' : 'pass');
      if (round === 2) assert.equal(report.checked, true);
      assert.equal(report.ref, ref);
      assert.equal(report.base, initial);
      assert.equal(git(reviewer, 'rev-parse', ref + '^{commit}'), ref);
    }
    assert.equal(dirs.size, 4);
    assert.equal(git(bare, 'rev-list', '--count', initial + '..' + ref), '2');
  });

  await t.test('manual publication survives restart, retry does not execute the task twice', async () => {
    const req = { ...task, id:'T-ABCDEF012346' };
    const conf = { ...cfg, autoPush:false };
    let calls = 0, dir;
    const run = async job => { calls++; dir=job.cwd; write(dir,'77'); return delivered; };
    await assert.rejects(makeRunner(a,conf,run)(req,signal), /推送/);
    const ref = head(dir);
    const destination = branch(req.id,1);
    assert.throws(() => git(bare, 'rev-parse', '--verify', destination));
    a.close(); stores.delete(a);
    a = open('worker');
    git(worker,'push','origin',ref + ':' + destination);
    const result = await makeRunner(a,conf,run)(req,signal);
    assert.equal(result.ref,ref);
    assert.equal(calls,1);
  });

  await t.test('review requires command evidence, protects read-only checkout and refuses a mismatched version', async () => {
    const request = { ...task, stage:'review', id:'T-ABCDEF012347', ref:initial,base:initial };
    const claims = { verdict:'pass', summary:'完成', evidence:'仅有文字结论' };
    const noChecks = await makeRunner(b,other,async()=>claims)(request,signal);
    assert.equal(noChecks.verdict, 'blocked');
    let attempted = false;
    await assert.rejects(makeRunner(b,other,async () => { attempted=true; return claims; })({
      ...request,ref:git(bare, 'rev-parse', branch(task.id,1)),
    },signal));
    assert.equal(attempted,false);
    await assert.rejects(makeRunner(b,other,async job => {
      assert.equal(job.write,false);
      write(job.cwd,'wrong');
      return { ...claims, checks:[{ name:'node',exitCode:0 }] };
    })(request,signal));
  });

  await t.test('sensitive files are refused before any publication', async () => {
    const request = { ...task, id:'T-ABCDEF012348' };
    await assert.rejects(makeRunner(a,cfg,async job => {
      writeFileSync(join(job.cwd,'.env'), 'fake=true');
      return delivered;
    })(request,signal), /敏感/);
    assert.equal(existsSync(join(worker,'.env')),false);
    assert.throws(() => git(bare,'rev-parse','--verify',branch(request.id,1)));
  });

  assert.equal(head(bare),initial);
  assert.equal(head(worker),initial);
  assert.equal(head(reviewer),initial);
  assert.equal(read(worker),'private draft');
  assert.equal(read(reviewer),'another draft');
  for (const dir of [worker,reviewer]) {
    assert.equal(git(dir,'branch','--show-current'),'main');
    assert.equal(git(dir,'status','--porcelain'),'M score.txt');
  }
});
