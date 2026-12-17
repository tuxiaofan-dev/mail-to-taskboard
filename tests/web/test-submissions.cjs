'use strict';
const fs = require('node:fs/promises'),
  path = require('node:path'),
  os = require('node:os');
const { test } = require('node:test'),
  assert = require('node:assert/strict');
const { check, status, hash, validate, decorate } = require('../../web/submissions.cjs');
const roster = ['甲', '乙'].map((leader, i) => ({
  leader,
  group: leader + '组',
  email: i + '@example.invalid',
  hashes: [hash('login' + i)],
}));
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'plans-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const opts = {
    dir,
    leaders: roster,
    filename: path.join(dir, 'latest.json'),
    now: Date.parse('2023-12-17T09:55:00+08:00'),
  };
  const sync = (one, two) =>
    fs.writeFile(
      opts.filename,
      JSON.stringify({
        day: '2023-12-17',
        at: opts.now,
        results: { [hash(roster[0].email)]: one, [hash(roster[1].email)]: two },
      }),
    );
  return { opts, sync };
}
test('拒绝重复的身份绑定', () => {
  validate(roster);
  assert.throws(() => validate([roster[0], { ...roster[1], hashes: roster[0].hashes }]));
});
test('当天未交标红、只提醒本人一次、补交自动解除', async (t) => {
  const { opts, sync } = await fixture(t);
  await sync('missing', 'received');
  const mine = { viewer: hash('LOGIN0') },
    other = { viewer: hash('login1') };
  const first = await status(opts, mine, true);
  assert.match(first.html, /甲组 · 甲 未提交/);
  assert(first.notice.popup);
  assert(!(await status(opts, mine, true)).notice.popup);
  assert.equal((await status(opts, other, true)).notice, null);
  assert.equal((await status(opts, { viewer: hash('ordinary') }, true)).notice, null);
  assert.equal((await status(opts, other, false)).html, '');
  await sync('received', 'received');
  const updated = await status(opts, mine, true);
  assert.equal(updated.notice, null);
  assert(!updated.html.includes('未提交'));
  assert.match(updated.html, /已收齐/);
});
test('未同步、过期、跨日和未识别邮件不误报', async (t) => {
  const { opts, sync } = await fixture(t);
  const viewer = { viewer: hash('login0') };
  assert.equal((await status(opts, viewer, true)).notice, null);
  await sync('uncertain', 'missing');
  assert.equal((await status(opts, viewer, true)).notice, null);
  await sync('missing', 'missing');
  for (const diff of [780000, 86400000]) {
    const result = await status({ ...opts, now: opts.now + diff }, viewer, true);
    assert(!result.html.includes('未提交'));
    assert.equal(result.notice, null);
  }
});
test('已核实的当日分工计为提交，普通邮件不计，页面不泄露邮箱或身份', async (t) => {
  const { opts, sync } = await fixture(t);
  const folder = path.join(opts.dir, 'archive', '2023-12-17');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(
    path.join(folder, 'index.html'),
    'const D=' +
      JSON.stringify({
        rows: [['甲组', '测试', [], 0]],
        mail: [
          ['08:00', '甲', '计划'],
          ['08:35', '乙', '其他来信'],
        ],
      }) +
      ';\n',
  );
  await sync('missing', 'missing');
  assert.deepEqual(
    (await check(opts)).rows.map((r) => r.status),
    ['received', 'missing'],
  );
  const body = await decorate(
    '<style></style><main><header></header></main>',
    opts,
    { viewer: hash('login1') },
    true,
  );
  assert(!body.includes('@') || !body.includes('@example.invalid'));
  assert(!body.includes(hash('login1')));
  assert(body.includes('乙组 · 乙 未提交'));
  assert(!body.includes('甲组 · 甲 未提交'));
});
test('自动版任务和状态按天生效，重试和复核不触发催交，人工版优先', async (t) => {
  const { opts, sync } = await fixture(t);
  await sync('received', 'received');
  const day = '2023-12-17',
    root = path.join(opts.dir, 'automatic'),
    key = day + '-abc';
  const folder = path.join(root, 'versions', key);
  await fs.mkdir(folder, { recursive: true });
  await fs.mkdir(path.join(root, 'archive'));
  await fs.symlink('../versions/' + key, path.join(root, 'archive', day));
  await fs.writeFile(
    path.join(folder, 'index.html'),
    '<title>自动版</title><style></style>const D=' +
      JSON.stringify({ rows: [['甲组', '员工', [], 0]], mail: [['09:00', '甲', '工作计划']] }) +
      ';\n',
  );
  await fs.writeFile(
    path.join(root, 'status.json'),
    JSON.stringify({ day, warnings: { 甲组: 'retry', 乙组: 'review' } }),
  );
  const { board } = require('../../web/calendar.cjs');
  const result = await status(opts, { viewer: hash('login1') }, true);
  assert.equal(result.notice, null);
  assert.equal(result.version, key);
  assert.match(result.html, /已收信，待复核/);
  assert.match(result.html, /保留上版，稍后重试/);
  assert.match(await board(opts.dir, 'index.html', null, opts.now), /自动版/);
  assert.match(await board(opts.dir, 'index.html', day, opts.now + 86400000), /自动版/);
  assert.match(await board(opts.dir, 'index.html', null, opts.now + 86400000), /今天的工作安排尚未发布/);
  const manual = path.join(opts.dir, 'archive', day);
  await fs.mkdir(manual, { recursive: true });
  await fs.writeFile(path.join(manual, 'index.html'), '人工版');
  assert.equal(await board(opts.dir, 'index.html', null, opts.now), '人工版');
  assert.equal((await status(opts, {}, true)).version, 'manual');
});
test('当天邮箱全部收齐后保留核对时间，不提示延迟，隔天重新核对', async (t) => {
  const { opts, sync } = await fixture(t);
  await sync('received', 'received');
  const result = await status({ ...opts, now: opts.now + 8 * 3600000 }, {}, true);
  assert.match(result.html, /已收齐/);
  assert.match(result.html, /邮箱核对 09:55/);
  assert.doesNotMatch(result.html, /同步延迟/);
  const tomorrow = await status({ ...opts, now: opts.now + 86400000 }, {}, true);
  assert.match(tomorrow.html, /待核对 2 组/);
});
