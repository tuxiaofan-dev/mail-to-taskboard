'use strict';
const { createGateway, internal, authorize, wecom } = require('../../web/server.cjs');
const assert = require('node:assert/strict');
const { test } = require('node:test');
const http = require('node:http');
const app = {
  corp: 'ww0000000000000000',
  agent: '12345',
  secret: require('node:crypto').randomBytes(18).toString('hex'),
};
const origin = 'https://board.example.org';
async function fixture(t, trial = false, configured = true, extra = {}) {
  let time = Date.now(),
    count = 0;
  const svc = createGateway({
    render: (dir, file) =>
      require('node:fs/promises').readFile(require('node:path').join(dir, file), 'utf8'),
    config: configured ? app : null,
    client: {
      identify: async (code) => {
        count++;
        if (code === 'failed') throw Error('unavailable');
        if (code === 'member') return { errcode: 0, userid: 'member' };
        if (code === 'guest') return { errcode: 0, openid: 'guest', external_userid: 'external' };
        if (code === 'partner') return { errcode: 0, userid: 'corp/partner' };
        return { errcode: 40029 };
      },
    },
    dir: __dirname + '/../fixtures',
    trial,
    now: () => time,
    ...extra,
  });
  await new Promise((r) => svc.listen(0, '127.0.0.1', r));
  t.after(() => svc.close());
  const request = (path, cookie = '', opts = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: svc.address().port,
          path,
          method: opts.method || 'GET',
          headers: { Host: 'board.example.org', Cookie: cookie, ...opts.headers },
        },
        (r) => {
          let body = '';
          r.on('data', (b) => (body += b));
          r.on('end', () => {
            const cookies = r.headers['set-cookie'] || [];
            assert.match(r.headers['cache-control'], /no-store/);
            if (body.includes('/board/auth/logout'))
              assert.equal(r.headers['referrer-policy'], 'same-origin');
            for (const h of cookies) assert.match(h, /Path=\/board\/; HttpOnly; Secure; SameSite=Lax/);
            resolve({
              body,
              status: r.statusCode,
              loc: r.headers.location,
              csp: r.headers['content-security-policy'],
              cookie: cookies.map((c) => c.split(';')[0]).join('; '),
            });
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  async function start(path = '/board/', mobile = false) {
    let res = await request(path, '', { headers: { 'User-Agent': mobile ? 'wxwork' : 'browser' } });
    if (!mobile) {
      assert.equal(res.status, 303);
      assert.match(res.loc, /^\/board\/auth\/login(\?|$)/);
      res = await request(res.loc);
      assert.equal(res.status, 200);
      assert(!res.body.includes(app.secret));
      assert(!res.body.includes('内部页'));
      assert.match(res.csp, /frame-src https:\/\/login.work.weixin.qq.com;/);
      const params = JSON.parse(res.body.match(/const params=(.*);/)[1]);
      assert.equal(params.login_type, 'CorpApp');
      assert.equal(params.redirect_uri, origin + '/board/auth/callback');
      assert.equal(
        params.state,
        new URL(
          res.body.match(/id="fallback" href="([^"]+)"/)[1].replaceAll('&amp;', '&'),
        ).searchParams.get('state'),
      );
      assert(res.body.includes('ww.createWWLoginPanel'));
      return { cookie: res.cookie, cb: '/board/auth/callback?state=' + params.state + '&code=' };
    }
    assert.equal(res.status, 303);
    const url = new URL(res.loc);
    assert.equal(url.hostname, mobile ? 'open.weixin.qq.com' : 'login.work.weixin.qq.com');
    assert.equal(url.searchParams.get('redirect_uri'), origin + '/board/auth/callback');
    assert(!res.loc.includes(app.secret));
    return {
      cookie: res.cookie,
      cb: '/board/auth/callback?state=' + url.searchParams.get('state') + '&code=',
    };
  }
  return { request, start, advance: (ms) => (time += ms), count: () => count };
}
test('桌面端登录不信任客户端状态，合法会话直接返回原页面', async (t) => {
  const f = await fixture(t);
  const url = '/board/auth/login?to=members.html';
  const login = await f.request(url + '&isWeComLogin=true');
  assert(!login.body.includes('内部页'));
  assert.equal(f.count(), 0);
  const { cookie, cb } = await f.start();
  const active = (await f.request(cb + 'member', cookie)).cookie;
  assert.equal((await f.request(url, active)).loc, '/board/members.html');
  assert.equal((await f.request('/board/auth/login?to=https://invalid.invalid', active)).loc, '/board/');
  assert.equal((await f.request('/board/auth/start', active)).loc, '/board/');
  assert.equal((await f.request('/board/auth/login?to=../', active)).loc, '/board/');
  assert.equal((await f.request('/board/auth/wecom.json')).status, 404);
  const phone = await f.request('/board/', '', { headers: { 'User-Agent': 'iPhone Mobile' } });
  assert.equal(new URL(phone.loc).hostname, 'login.work.weixin.qq.com');
});
test('三页及两种登录入口均受保护', async (t) => {
  const f = await fixture(t);
  for (const p of ['/board/', '/board/index.html', '/board/members.html', '/board/overview.html']) {
    for (const mobile of [true, false]) {
      const { cb, cookie } = await f.start(p, mobile);
      const result = await f.request(cb + 'member', cookie);
      assert.equal(result.status, 303);
      assert.equal(result.loc, p);
      assert(!result.cookie.includes('member'));
      const page = await f.request(p, result.cookie);
      assert.equal(page.status, 200);
      assert(page.body.includes('内部页'));
      assert(page.body.includes('退出登录'));
    }
  }
});
test('非成员、外部联系人、互联企业和错误响应拒绝', async (t) => {
  const f = await fixture(t);
  for (const [code, expect] of [
    ['guest', 403],
    ['partner', 403],
    ['failed', 503],
    ['invalid', 502],
  ]) {
    const { cb, cookie } = await f.start();
    const res = await f.request(cb + code, cookie);
    assert.equal(res.status, expect);
    assert(!res.cookie.includes('mtb-session'));
    assert(!res.body.includes('内部页'));
  }
  for (const r of [
    { userid: ' ' },
    { userid: 'a', external_userid: 'x' },
    { userid: 'b', openid: 'x' },
    { userid: 'a/b' },
    { userid: 'a\\b' },
    {},
  ])
    assert(!internal({ errcode: 0, ...r }));
});
test('回调绑定浏览器、一次有效且五分钟超时', async (t) => {
  const f = await fixture(t);
  const { cb, cookie } = await f.start();
  assert.equal((await f.request(cb + 'member', '')).status, 400);
  assert.equal((await f.request(cb + 'member&code=member', cookie)).status, 400);
  assert.equal(f.count(), 0);
  const results = await Promise.all([
    f.request(cb + 'member', cookie),
    f.request(cb + 'member', cookie),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [303, 400]);
  assert.equal(f.count(), 1);
  const fresh = await f.start();
  f.advance(300001);
  assert.equal((await f.request(fresh.cb + 'member', fresh.cookie)).status, 400);
});
test('会话过期、主动退出、跨站退出及跳转限制', async (t) => {
  const f = await fixture(t);
  const login = async () => {
    const p = await f.start('/board/auth/start?next=https://invalid.invalid');
    const r = await f.request(p.cb + 'member', p.cookie);
    assert.equal(r.loc, '/board/');
    return r.cookie;
  };
  let c = await login();
  const out = '/board/auth/logout';
  assert.equal((await f.request(out, c, { method: 'POST' })).status, 403);
  assert.equal((await f.request(out, c, { method: 'POST', headers: { Origin: 'null' } })).status, 403);
  assert.equal((await f.request(out, c, { method: 'POST', headers: { Origin: origin } })).status, 200);
  assert.equal((await f.request('/board/', c)).status, 303);
  c = await login();
  f.advance(7200001);
  assert.equal((await f.request('/board/', c)).status, 303);
});
test('未配置和试运行状态均不可读取业务内容', async (t) => {
  const off = await fixture(t, false, false);
  assert.equal((await off.request('/board/')).status, 503);
  const f = await fixture(t, true);
  const { cb, cookie } = await f.start();
  const result = await f.request(cb + 'member', cookie);
  assert.equal(result.loc, '/board/auth/verified');
  assert.equal((await f.request(result.loc, result.cookie)).status, 200);
  assert.equal((await f.request('/board/', result.cookie)).status, 403);
  assert.equal((await f.request('/board/unknown.html', result.cookie)).status, 404);
});
test('应用配置兼容两类企业编号', () => {
  const { readConfig } = require('../../web/server.cjs');
  for (const prefix of ['wx', 'ww', 'az']) {
    const cfg = { ...app, corp: prefix + '0'.repeat(16) };
    if (prefix === 'az') assert.throws(() => readConfig(cfg));
    else assert.deepEqual(readConfig(cfg), cfg);
  }
});
test('核对目标自建应用，拒绝误用其他应用', async (t) => {
  let name = '其他应用';
  t.mock.method(globalThis, 'fetch', async (url) => ({
    ok: true,
    json: async () =>
      url.pathname.endsWith('/gettoken')
        ? { errcode: 0, access_token: 'dummy', expires_in: 7200 }
        : {
            errcode: 0,
            name,
            agentid: app.agent,
            close: 0,
            allow_partys: { partyid: [1] },
            redirect_domain: 'board.example.org',
          },
  }));
  const api = wecom(app);
  await assert.rejects(api.check());
  name = '工作看板';
  assert.deepEqual(await api.check(), { active: true, rootVisible: true, domainMatches: true });
});
test('归档链接经扫码与企微网页授权后保留日期，非法日期和直接读取归档都被拒绝', async (t) => {
  const f = await fixture(t);
  for (const mobile of [true, false]) {
    const url = '/board/members.html?date=2023-12-16';
    const { cb, cookie } = await f.start(url, mobile);
    const active = await f.request(cb + 'member', cookie);
    assert.equal(active.loc, url);
    assert.equal(
      (await f.request('/board/auth/login?to=members.html&date=2023-12-16', active.cookie)).loc,
      url,
    );
    assert.equal((await f.request('/board/archive/2023-12-16/members.html', active.cookie)).status, 404);
  }
  for (const query of ['2023-02-29', '..%2F', '2023-12-16&date=2023-12-16', '2099-12-17', '']) {
    assert.equal((await f.request('/board/?date=' + query)).status, 400);
  }
});
test('按北京时间零点切换，未发布的日期不沿用旧任务', async (t) => {
  const { board, localDay, validDay } = require('../../web/calendar.cjs'),
    fs = require('node:fs/promises'),
    path = require('node:path');
  const midnight = Date.parse('2023-12-16T16:00:00Z');
  assert.equal(localDay(midnight - 1), '2023-12-16');
  assert.equal(localDay(midnight), '2023-12-17');
  assert(validDay('2028-02-29'));
  assert(!validDay('2023-02-29'));
  const base = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'board-calendar-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const yesterday = path.join(base, 'archive', '2023-12-16');
  await fs.mkdir(yesterday, { recursive: true });
  await fs.writeFile(
    path.join(yesterday, 'index.html'),
    '<style></style><header><small>日期</small></header><main>昨日计划</main>',
  );
  const fresh = await board(base, 'index.html', null, midnight);
  assert(fresh.includes('尚未发布') && !fresh.includes('昨日计划'));
  assert(fresh.includes('value="2023-12-17" selected'));
  const old = await board(base, 'index.html', '2023-12-16', midnight);
  assert(old.includes('昨日计划') && old.includes('value="2023-12-16" selected'));
  assert((await board(base, 'index.html', null, midnight - 1)).includes('昨日计划'));
});
test('只有指定本人在当天从本站提交的单次查收请求被接受', async (t) => {
  const fs = require('node:fs'),
    path = require('node:path'),
    { hash } = require('../../web/submissions.cjs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'mtb-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const route = '/board/auth/refresh',
    now = Date.now(),
    day = require('../../web/calendar.cjs').localDay(now);
  const headers = { Origin: origin, 'X-MTB-View': 'board', 'X-MTB-Day': day };
  const post = { method: 'POST', headers };
  const leaders = [
    { group: '甲组', leader: '甲', hashes: [hash('member')], email: 'a@example.invalid' },
  ];
  const refresh = { dir, hashes: [hash('owner')] };
  const f = await fixture(t, false, true, {
    leaders,
    refresh,
    now: () => now,
    render: async () => '<style></style><main><header></header>内部页</main>',
  });
  assert.equal((await f.request(route, '', post)).status, 401);
  const login = await f.start(),
    cookie = (await f.request(login.cb + 'member', login.cookie)).cookie;
  assert.equal((await f.request(route, cookie, post)).status, 403);
  assert(!(await f.request('/board/', cookie)).body.includes('class="mtbRefresh"'));
  refresh.hashes = [hash('member')];
  assert((await f.request('/board/', cookie)).body.includes('class="mtbRefresh"'));
  for (const p of ['/board/overview.html', '/board/?date=2020-01-01'])
    assert(!(await f.request(p, cookie)).body.includes('class="mtbRefresh"'));
  assert.equal((await f.request(route, cookie)).status, 405);
  for (const override of [
    { Origin: 'https://example.invalid' },
    { 'X-MTB-Day': '2020-01-01' },
    { 'X-MTB-View': '' },
  ])
    assert.equal(
      (await f.request(route, cookie, { method: 'POST', headers: { ...headers, ...override } })).status,
      403,
    );
  const pair = await Promise.all([f.request(route, cookie, post), f.request(route, cookie, post)]);
  assert.deepEqual(pair.map((x) => x.status).sort(), [202, 409]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'request.json'))).day, day);
  assert((await f.request('/board/', cookie)).body.includes('正在核对今天的组长邮件'));
});
