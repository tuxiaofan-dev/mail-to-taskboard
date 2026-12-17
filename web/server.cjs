'use strict';
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { board, validDay, localDay } = require('./calendar.cjs');
const submissions = require('./submissions.cjs');
const refreshJobs = require('./refresh.cjs');
const { site, root, origin, active, asset } = require('./settings.cjs');
const hostname = new URL(origin).host;
const callback = origin + root + 'auth/callback';
const pages = new Map([
  [root, 'index.html'],
  [root + 'index.html', 'index.html'],
  [root + 'members.html', 'members.html'],
  [root + 'overview.html', 'overview.html'],
]);
const sid = '__Secure-mtb-session';
const nonce = '__Secure-mtb-login';
const lifetime = site.sessionMinutes * 60;
const loginPath = root + 'auth/login';
const sdk = path.join(__dirname, '../node_modules/@wecom/jssdk/dist/wecom.global.prod.js');
const loginAssets = new Map([
  [root + 'auth/wecom.js', { file: sdk, type: 'text/javascript; charset=utf-8' }],
  [root + 'auth/mark.svg', { file: asset, type: 'image/svg+xml' }],
]);
const loginTemplate = fs
  .readFileSync(path.join(__dirname, 'desktop.html'), 'utf8')
  .replaceAll('%%root%%', root)
  .replaceAll('%%site%%', site.name);
function desktopPage(config, state, scriptNonce) {
  const url = new URL(authorize(config, state, false));
  const params = Object.fromEntries(url.searchParams);
  return loginTemplate
    .replaceAll('%%nonce%%', scriptNonce)
    .replace('%%params%%', JSON.stringify(params).replaceAll('<', '\\u003c'))
    .replace('%%fallback%%', url.href.replaceAll('&', '&amp;'));
}
const rand = () => crypto.randomBytes(32).toString('hex');
const digest = (value) => crypto.createHash('sha256').update(value).digest('hex');
function readConfig(data) {
  if (
    !/^w[wx][a-z0-9]{16}$/i.test(data.corp) ||
    !/^[1-9][0-9]+$/.test(String(data.agent)) ||
    typeof data.secret !== 'string' ||
    !/^[A-Za-z0-9_-]{12,256}$/.test(data.secret)
  )
    throw Error('Invalid application configuration');
  return data;
}
function authorize(config, state, inside) {
  const params = new URLSearchParams({
    appid: config.corp,
    agentid: String(config.agent),
    redirect_uri: callback,
    state,
  });
  if (inside)
    return (
      'https://open.weixin.qq.com/connect/oauth2/authorize?' +
      params +
      '&response_type=code&scope=snsapi_base#wechat_redirect'
    );
  return 'https://login.work.weixin.qq.com/wwlogin/sso/login?login_type=CorpApp&' + params;
}
function wecom(config) {
  let pending,
    cached,
    expires = 0;
  async function api(endpoint, query) {
    const url = new URL('https://qyapi.weixin.qq.com/cgi-bin/' + endpoint);
    url.search = new URLSearchParams(query).toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(7000), redirect: 'error' });
    if (!response.ok) throw Error('WeCom upstream error');
    const data = await response.json();
    if (!Number.isInteger(data.errcode)) throw Error('WeCom invalid response');
    if (data.errcode) console.warn('WeCom', endpoint, data.errcode);
    return data;
  }
  async function token() {
    if (cached && Date.now() < expires) return cached;
    if (!pending)
      pending = (async () => {
        const t = await api('gettoken', { corpid: config.corp, corpsecret: config.secret });
        if (t.errcode !== 0 || !t.access_token) throw Error('WeCom token unavailable');
        cached = t.access_token;
        expires = Date.now() + Math.max(0, Math.min(Number(t.expires_in) || 0, 7200) - 300) * 1000;
        return cached;
      })().finally(() => (pending = null));
    return pending;
  }
  return {
    async identify(code) {
      const result = await api('auth/getuserinfo', { access_token: await token(), code });
      if ([40014, 42001].includes(result.errcode)) expires = 0;
      return result;
    },
    async check() {
      const a = await api('agent/get', { access_token: await token(), agentid: config.agent });
      if (
        a.errcode !== 0 ||
        a.name !== (config.appName || '工作看板') ||
        String(a.agentid) !== String(config.agent) ||
        Number(a.close) !== 0
      )
        throw Error('App unavailable');
      return {
        active: true,
        rootVisible: a.allow_partys?.partyid?.some((id) => String(id) === '1') === true,
        domainMatches: String(a.redirect_domain || '')
          .split(/[;,\s]/)
          .includes(new URL(origin).hostname),
      };
    },
  };
}
function internal(data) {
  return (
    data?.errcode === 0 &&
    typeof data.userid === 'string' &&
    data.userid.trim() !== '' &&
    !/[\/\\\s\x00-\x1f]/.test(data.userid) &&
    !data.openid &&
    !data.external_userid
  );
}
function page(title, message, link) {
  return (
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>团队工作看板</title><style>body{margin:0;background:#f1f5f6;font:16px/1.7 "PingFang SC",sans-serif;color:#143246}main{margin:15vh auto;padding:30px;max-width:410px;background:white;border-radius:16px}b{color:#08776c}h1{font-size:24px}a{display:inline-block;background:#08776c;padding:10px 18px;border-radius:8px;color:white;text-decoration:none}</style><main><b>团队工作看板</b><h1>' +
    title +
    '</h1><p>' +
    message +
    '</p>' +
    (link ? '<a href="' + root + 'auth/start">使用企业微信登录</a>' : '') +
    '</main></html>'
  );
}
function createGateway({
  config,
  client,
  dir = path.resolve('.runtime/live'),
  now = Date.now,
  trial = false,
  render = board,
  leaders = [],
  receiptFile,
  refresh = null,
  demo = false,
}) {
  const states = new Map(),
    sessions = new Map();
  function save(map, key, val) {
    if (map.size >= 20000) throw Error('Full');
    map.set(digest(key), val);
  }
  const cleanup = setInterval(() => {
    for (const map of [states, sessions]) for (const [k, v] of map) if (v.until <= now()) map.delete(k);
  }, 60000);
  cleanup.unref();
  const app = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    function html(status, body) {
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(body);
    }
    function go(to) {
      res.writeHead(303, { Location: to });
      res.end();
    }
    function cookie(name) {
      const vals = (req.headers.cookie || '')
        .split(';')
        .map((v) => v.trim())
        .filter((v) => v.startsWith(name + '='));
      return vals.length === 1 ? vals[0].slice(name.length + 1) : '';
    }
    function set(name, value, ttl) {
      res.appendHeader(
        'Set-Cookie',
        name + '=' + value + '; Max-Age=' + ttl + '; Path=' + root + '; HttpOnly; Secure; SameSite=Lax',
      );
    }
    const invalid = () => html(400, page('登录已失效', '请返回看板，重新使用企业微信登录。', true));
    try {
      if (req.headers.host !== hostname)
        return html(400, page('访问地址有误', '请从配置的站点访问。', false));
      if (root !== '/' && (req.url === '/' || req.url === root.slice(0, -1))) return go(root);
      if (!req.url.startsWith(root) || req.url.startsWith('//')) return html(404, '');
      const url = new URL(req.url, origin),
        p = url.pathname;
      if (p === root + 'auth/logout') {
        if (req.method !== 'POST' || req.headers.origin !== origin) return html(403, '');
        sessions.delete(digest(cookie(sid)));
        set(sid, '', 0);
        set(nonce, '', 0);
        return html(200, page('已退出登录', '如需继续查看今日工作，请重新登录。', true));
      }
      if (p === root + 'auth/refresh') {
        if (req.method !== 'POST') return html(405, '');
        const session = sessions.get(digest(cookie(sid))),
          ms = now();
        if (!session || session.until <= ms) return html(401, '');
        if (
          trial ||
          !config ||
          !client ||
          !leaders.length ||
          req.headers.origin !== origin ||
          req.headers['x-mtb-view'] !== 'board' ||
          req.headers['x-mtb-day'] !== localDay(ms) ||
          url.search ||
          req.headers['transfer-encoding'] ||
          Number(req.headers['content-length'] || 0) !== 0
        )
          return html(403, '');
        return html(refreshJobs.submit({ now: ms, leaders, refresh }, session), '');
      }
      if (!['GET', 'HEAD'].includes(req.method)) return html(405, '');
      if (loginAssets.has(p)) {
        const { file, type } = loginAssets.get(p);
        const body = await fs.promises.readFile(file);
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' });
        return res.end(body);
      }
      if (
        !pages.has(p) &&
        p !== loginPath &&
        !['auth/start', 'auth/callback', 'auth/verified', 'auth/receipts']
          .map((s) => root + s)
          .includes(p)
      )
        return html(404, '');
      if (demo && !pages.has(p) && p !== root + 'auth/receipts') return html(404, '');
      if (!demo && (!config || !client))
        return html(503, page('暂时无法登录', '企业微信登录服务暂不可用，请联系管理员。', false));
      const session = demo ? { viewer: 'demo', until: Infinity } : sessions.get(digest(cookie(sid)));
      const logged = !!session && session.until > now();
      const checks = { dir, leaders, now: now(), filename: receiptFile, refresh };
      if (p === root + 'auth/receipts') {
        if (!logged) return html(401, '');
        if (trial || !leaders.length || req.headers['x-mtb-view'] !== 'board' || req.method !== 'GET')
          return html(403, '');
        const reply = await submissions.status(checks, session, url.searchParams.get('view') === 'team');
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify(reply));
      }
      if (p === root + 'auth/callback') {
        const state = url.searchParams.get('state'),
          code = url.searchParams.get('code');
        if (
          !state ||
          !/^[0-9a-f]{64}$/.test(state) ||
          url.searchParams.getAll('state').length !== 1 ||
          url.searchParams.getAll('code').length !== 1 ||
          !code ||
          Buffer.byteLength(code) > 512
        )
          return invalid();
        const record = states.get(digest(state));
        if (!record || record.until <= now() || record.binder !== digest(cookie(nonce)))
          return invalid();
        states.delete(digest(state));
        set(nonce, '', 0);
        const user = await client.identify(code);
        if (user?.errcode !== 0)
          return html(
            502,
            page('未能验证企业身份', '请重新使用企业微信登录。若仍然失败，请联系管理员。', true),
          );
        if (!internal(user))
          return html(
            403,
            page('请使用本企业身份', '仅限本企业的企业微信内部成员。请切换企业后重新登录。', true),
          );
        sessions.delete(digest(cookie(sid)));
        const id = rand();
        save(sessions, id, { until: now() + lifetime * 1000, viewer: submissions.hash(user.userid) });
        set(sid, id, lifetime);
        return go(trial ? root + 'auth/verified' : record.to);
      }
      if (p === root + 'auth/verified' && trial && logged)
        console.log('MTB trial: member and session verified');
      if (p === root + 'auth/verified')
        return logged
          ? html(200, page('企业身份验证成功', '已确认您是本企业企业微信成员。', false))
          : invalid();
      const target = p === loginPath ? root + (url.searchParams.get('to') || '') : p;
      const destination = pages.has(target) ? target : root;
      const date = url.searchParams.get('date');
      if (
        date !== null &&
        (url.searchParams.getAll('date').length !== 1 || !validDay(date) || date > localDay(now()))
      )
        return html(400, page('日期无效', '请选择今天或以前的日期。', true));
      const to = destination + (date ? '?date=' + date : '');
      if (logged && (p === root + 'auth/start' || p === loginPath))
        return go(trial ? root + 'auth/verified' : to);
      if (!logged) {
        const ua = req.headers['user-agent'] || '';
        const inside = /wxwork/i.test(ua);
        const desktop = !inside && !/Android|iPhone|iPad|iPod|Mobile/i.test(ua);
        if (desktop && p !== loginPath) {
          const query = new URLSearchParams();
          if (destination !== root) query.set('to', pages.get(destination));
          if (date) query.set('date', date);
          return go(loginPath + (query.size ? '?' + query : ''));
        }
        const state = rand(),
          binding = rand();
        save(states, state, { until: now() + 300000, binder: digest(binding), to });
        set(nonce, binding, 300);
        if (!desktop) return go(authorize(config, state, inside));
        const scriptNonce = rand();
        res.setHeader('Referrer-Policy', 'strict-origin');
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-" +
            scriptNonce +
            "'; img-src 'self'; frame-src https://login.work.weixin.qq.com; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        );
        return html(200, desktopPage(config, state, scriptNonce));
      }
      if (trial) return html(403, '');
      let source = await render(dir, pages.get(p), date, checks.now);
      if (leaders.length && req.method === 'GET') {
        const internalView =
          pages.get(p) !== 'overview.html' && (!date || date === localDay(checks.now));
        source = await submissions.decorate(source, checks, session, internalView);
        res.setHeader(
          'Content-Security-Policy',
          res.getHeader('Content-Security-Policy') + "; connect-src 'self';",
        );
      }
      // Chrome sends Origin: null for a POST form under no-referrer.
      res.setHeader('Referrer-Policy', 'same-origin');
      const logout = demo
        ? '<footer>本地演示 · 全部为虚构数据 · 未连接邮件或 AI 服务</footer>'
        : '<form action="' +
          root +
          'auth/logout" method="post" style="margin:16px 0;text-align:right"><button type="submit">退出登录</button></form>';
      return html(200, source.replace('</main>', logout + '</main>'));
    } catch {
      if (!res.headersSent) html(503, page('登录服务暂不可用', '请稍后重试或联系管理员。', true));
      else res.end();
    }
  });
  app.on('close', () => clearInterval(cleanup));
  return app;
}
module.exports = { createGateway, internal, authorize, wecom, readConfig };
if (require.main === module) {
  if (!active) throw Error('请从 app.py 启动服务');
  const { demo, dir, leaders, receiptFile, refresh, port } = active;
  if (
    demo &&
    (origin !== 'http://127.0.0.1:' + port || dir !== path.resolve(__dirname, '../.runtime/demo'))
  )
    throw Error('演示模式仅允许访问隔离目录');
  const config = demo
    ? null
    : readConfig({ ...active.wecom, secret: process.env.TASKBOARD_WECOM_SECRET });
  delete process.env.TASKBOARD_WECOM_SECRET;
  const client = config ? wecom(config) : null;
  if (!demo && !fs.existsSync(sdk)) throw Error('请先安装企业微信登录依赖');
  const serve = () =>
    createGateway({
      config,
      client,
      dir,
      leaders: submissions.validate(leaders),
      refresh,
      receiptFile,
      demo,
    }).listen(port, '127.0.0.1', () => console.log('看板已启动 ' + origin + root));
  if (demo) serve();
  else
    client
      .check()
      .then(() => serve())
      .catch(() => {
        console.error('企微应用校验失败，请检查企业、应用和授权范围。');
        process.exitCode = 1;
      });
}
