'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const read = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const date = process.argv[2];
assert(require('../web/calendar.cjs').validDay(date));
const pretty = date.replaceAll('-', '.'),
  stamp = date.replaceAll('-', ''),
  weekday = '周' + '日一二三四五六'[new Date(date).getUTCDay()];
const input = process.argv[3] === '--stdin' ? JSON.parse(fs.readFileSync(0, 'utf8')) : null;
assert(input?.out && input?.data);
const { data, roster } = input;
const site = { ...require('../config.example.json').site, ...input.site };
assert(/^[\p{L}\p{N} _·-]{1,40}$/u.test(site.name));
assert(site.areas.every((a) => /^[\p{L}\p{N}_-]{1,16}$/u.test(a)));
assert(data.projects.every((p) => p[2].split(' ').every((a) => !a || site.areas.includes(a))));
assert(!/[<>&]/.test(JSON.stringify(data)), '请核对正文中的特殊字符');
const { groups, summary, focus, asof } = data;
assert.equal(new Set(groups.map((g) => g[0])).size, groups.length, '同一小组的来信应先归并');
for (const [team, , leader] of groups)
  assert(
    roster.some((row) => row.group === team && row.leader === leader),
    '小组与登记组长不匹配，请先核对通讯录',
  );
const icons = JSON.parse(read('icons.json'));
const projects = data.projects.map(([t, desc, area], i) => [t, desc, '', area, icons[i % icons.length]]);
const labels = [],
  rows = [],
  mail = [],
  reminders = [];
for (const [team, time, leader, subject, reminder, people] of groups) {
  const m = mail.length;
  mail.push([time, leader, subject]);
  reminders.push(reminder);
  for (const [person, ...tasks] of people) {
    const status = data.groupStatuses?.[team]?.[person] || data.statuses?.[person] || '今日计划';
    assert(['今日计划', '进行中', '休假'].includes(status));
    assert(
      (status === '休假' ? tasks.length === 0 : tasks.length > 0) &&
        tasks.every((t) => t.length === 2 && !t[0].includes('|')),
    );
    rows.push([team, person, tasks.map((t) => t[1]), m, ...(status === '今日计划' ? [] : [status])]);
    labels.push(tasks.map((t) => t[0]).join('|'));
  }
}
const groupRows = rows.filter((r) => r[1] === '组内任务');
const teamCount = groupRows.flatMap((r) => r[2]).length;
const absent = rows.filter((r) => r[4] === '休假').length;
const peopleCount = rows.length - groupRows.length - absent;
const presence = absent ? '，另有 ' + absent + ' 人休假' : '';
const rosterSize = peopleCount + absent;
const n = rows.flatMap((r) => r[2]).length;
const report =
  groups.length + ' 个小组共 ' + n + ' 项计划，' + peopleCount + ' 人有明确分工' + presence + '。';
const shared = groupRows
  .map((r) => r[0] + '有 ' + r[2].length + ' 项工作未单列执行人，列在“组内任务”中。')
  .join('');
const coverage = groups.length + ' 个小组已发布分工，' + peopleCount + ' 人有明确分工' + presence + '。';
const d = {
  brand: site.name,
  lead: report + shared,
  title: '人员分工',
  who: '成员 / 小组',
  stats: [
    [groups.length, '组长来信'],
    [peopleCount, '明确分工人数'],
    [n, '计划条目'],
    [teamCount, '组内任务'],
  ],
  note: coverage + '点击邮件时间可查看全组分工。',
  scope: '' + site.name + ' · 日计划 · ' + pretty + ' ' + asof + ' 核对 · 本地时间',
  focus,
  mail,
  rows,
};
const base = read('base.css'),
  css = base + read('theme.css');
const logo = fs.readFileSync(path.join(__dirname, '../web/assets/mark.svg')).toString('base64');
const out = input.out;
fs.mkdirSync(out, { recursive: true });
const write = (name, html) => fs.writeFileSync(path.join(out, name), html);
const heading =
  '<header><b class="brand"><img alt="Taskboard" src="data:image/svg+xml;base64,' +
  logo +
  '"><span>' +
  site.name +
  '</span></b><small>' +
  pretty +
  '　' +
  weekday +
  '</small></header>';
const header = heading.replace(
  '<small>',
  '<nav class="tabs" aria-label="看板视图"><a href="#staff">员工任务</a><a href="#business">部门重点</a><a href="#all">全员明细</a></nav><small>',
);
const start = (title, style) =>
  '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
  title +
  ' · ' +
  pretty +
  '</title><style id="theme">' +
  style +
  read('brand.css') +
  '</style><main>';
const wave =
  '<svg class="waves" aria-hidden="true" viewBox="0 0 580 160" preserveAspectRatio="none" fill="none">' +
  Array.from(
    { length: 19 },
    (_, k) =>
      '<path d="M0 ' +
      (171 + k * 3) +
      ' C 190 ' +
      (181 - k * 8) +
      ', 290 ' +
      (4 + k * 10) +
      ',580 ' +
      (5 + k * 5) +
      '" stroke="#76cbbc" stroke-width="1" opacity="' +
      (0.09 + k * 0.008) +
      '"/>',
  ).join('') +
  '</svg>';
const dl =
  '<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true"><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></svg>';
const staff =
  '<div id="staff"><div class="intro"><div><h1>个人工作安排</h1><p>点击姓名查看任务。' +
  coverage +
  '</p></div><div class="actions"><button class="primary saveperson">' +
  dl +
  '保存个人任务页</button></div></div>' +
  '<div class="layout"><aside class="directory"><div class="rosterTitle"><h2>全部成员</h2><small>' +
  groups.length +
  ' 组 · ' +
  rosterSize +
  ' 人</small></div><input type="search" aria-label="搜索成员" placeholder="查找姓名或小组" id="lookup"><div id="directory"></div><p id="noName" hidden>没有匹配结果</p></aside><div class="content"><div class="selectline"><select id="choose" aria-label="选择成员"></select><button class="primary saveperson">' +
  dl +
  ' 保存个人页</button></div><div id="card" aria-live="polite"></div><button class="returnList" id="backlist">↑ 返回组员名单</button><p class="footnote no-print">单独分享时，请保存个人任务页。主看板包含全员分工和邮件索引。</p></div></div></div>';
const renderProject = ([title, detail, benefit, area, path], i) =>
  '<article class="project" data-areas="' +
  area +
  '"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.75"><path d="' +
  path +
  '"/></svg><div><h3>' +
  title +
  '</h3><p>' +
  detail +
  '</p>' +
  (benefit ? '<small class="' + (i === 2 ? 'wait' : '') + '">' + benefit + '</small>' : '') +
  '</div></article>';
const keyHeading = projects.length >= 3 ? '三项重点' : '重点工作';
const biz = (internal) =>
  '<div class="brief-banner">' +
  wave +
  '<div><h1>' +
  site.name +
  '今日重点</h1><p>' +
  summary +
  '</p></div><div class="stamp"><b>' +
  pretty.slice(5) +
  '</b><span>' +
  weekday +
  '<br>' +
  pretty.slice(0, 4) +
  ' 年</span></div></div>' +
  '<div class="filters" role="group" aria-label="按业务筛选">' +
  ['', ...site.areas]
    .map(
      (t) =>
        '<button data-area="' + t + '" aria-pressed="' + !t + '">' + (t || '全部业务') + '</button>',
    )
    .join('') +
  (internal ? '<button class="save" id="savebusiness">' + dl + '保存跨部门版</button>' : '') +
  '</div>' +
  (projects.length
    ? '<div class="business-grid"><section class="sheet"><h2>' +
      keyHeading +
      '</h2>' +
      projects.slice(0, 3).map(renderProject).join('') +
      '</section>' +
      (projects.length > 3
        ? '<section class="sheet extra"><h2>其他业务安排</h2>' +
          projects.slice(3).map(renderProject).join('') +
          '</section>'
        : '') +
      '</div>'
    : '') +
  '<p class="footnote"><b id="showing" aria-live="polite">今日工作安排</b>　信息截至 ' +
  asof +
  '。</p>';
const extraCss =
  '.business-grid .sheet{margin:0}@media(max-width:780px){.business-grid .sheet{margin:12px 0}}.numbers{font-variant-numeric:tabular-nums}.saveperson:disabled{opacity:.45;cursor:default}';
const bs = read('business.js');
const standalone =
  start('' + site.name + '今日重点', css + extraCss) +
  heading +
  biz(false) +
  '</main><script>' +
  bs +
  '</script></html>';

if (input)
  d.links = rows.map(([team, name]) =>
    require('node:crypto')
      .createHash('sha256')
      .update(JSON.stringify([team, name]))
      .digest('hex')
      .slice(0, 16),
  );
if (input && data.sourceTimes) d.sourceTimes = data.sourceTimes;
if (input && data.legacy) d.legacy = data.legacy;
d.reminders = reminders;
d.stamp = stamp;
d.pretty = pretty;
const requirements = [...new Set(reminders.filter(Boolean))]
  .map(
    (text) =>
      groups
        .filter((g) => g[4] === text)
        .map((g) => g[0])
        .join('、') +
      '需在' +
      text.replace(/^下班前/, '下班前'),
  )
  .join('');
const statuses = [...new Set(rows.map((r) => r[4] || '今日计划'))];
let detailBody = read('detail.html')
  .replace('%%requirements%%', requirements)
  .replace('<option>今日计划</option>', statuses.map((s) => '<option>' + s + '</option>').join(''));
if (!requirements) detailBody = detailBody.replace(/<section><h2>下班前核对[\s\S]*?<\/section>/, '');
if (!focus.length)
  detailBody = detailBody.replace('<section><div class="line">', '<section hidden><div class="line">');
const detailScript = 'const D=' + JSON.stringify(d) + ';\n' + read('detail.js');
const content =
  start('' + site.name + '工作看板', css + extraCss + read('groups.css') + read('leader.css')) +
  header +
  '<template id="wave">' +
  wave +
  '</template>' +
  staff +
  '<div id="mailroom" hidden></div><div id="business" hidden>' +
  biz(true) +
  '</div><div id="all" hidden>' +
  detailBody.replace('邮件索引', '各组成员与来源邮件') +
  '</div></main><script id="filterscript">' +
  bs +
  '</script><script>' +
  detailScript +
  '\nconst labels=' +
  JSON.stringify(labels) +
  ';\n' +
  read('personal.js').replace('/*GROUPS*/', read('group.js')) +
  '</script></html>';
write('index.html', content);
write('overview.html', standalone);

function buildMembers() {
  const D = d,
    groups = D.mail.map((_, m) => m),
    roster = (m) => D.rows.filter((r) => r[3] === m);
  const lead = (m) => D.mail[m][1],
    badge = (r) => (lead(r[3]) === r[1] ? '<span class="leadTag">组长</span>' : '');
  const legacyAnchor = (r) => {
    const i = D.legacy?.findIndex(([team, name]) => team === r[0] && name === r[1]);
    return i >= 0 ? '<span id="p' + i + '" aria-hidden="true"></span>' : '';
  };
  const href = (r) => 'p' + (D.links?.[D.rows.indexOf(r)] ?? D.rows.indexOf(r));
  const style = content.split('<style id="theme">')[1].split('</style>')[0];
  let html =
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    site.name +
    '组员任务卡 · ' +
    pretty +
    '</title><style>' +
    style +
    '.directory{display:block;position:sticky;top:12px;align-self:start}.names a{display:grid;place-items:center;font-weight:550;min-height:40px;text-decoration:none;background:#edf4f4;color:#125854;border-radius:6px;font-size:14px}.names a:hover,.names a:focus-visible{background:#0b7067;color:white}.unit .names{grid-template-columns:repeat(4,1fr)}.names a small{font-size:11px;color:#8c4816}.teamcards{display:grid;grid-template-columns:1fr;gap:10px;margin:12px 0 24px}.grouphead{padding:16px 22px}.grouphead p{font-size:14px}.team{scroll-margin-top:12px}.grouphead h2{margin-bottom:3px}.member:target{background:#f4fffa}.unit:first-child{margin-top:0}.member{padding:16px 22px}.names a:has(small){background:#fff1db;color:#88461f}@media(max-width:780px){.directory{position:static;padding:15px 12px}.names a{flex:0 0 calc((100% - 15px)/4)}.unit .names{display:flex}.intro{margin-bottom:10px}.grouphead,.member{padding:14px 16px}}@media(max-width:357px){.names a{flex-basis:calc((100% - 10px)/3)}}@media print{.directory{display:none}.teamcards{display:block}.member{margin-top:8px}}' +
    read('leader.css') +
    '</style><main id="list"><header>' +
    content.split('<header>')[1].split('<nav')[0] +
    '<small>' +
    pretty +
    '　' +
    weekday +
    '</small></header><div class="intro"><div><h1>组员任务卡</h1><p>点击姓名查看任务。' +
    report +
    shared +
    '</p></div></div><div class="layout"><aside class="directory">' +
    groups
      .map(
        (m) =>
          '<div class="unit"><h3>' +
          roster(m)[0][0] +
          '<span class="leadBy">组长 ' +
          lead(m) +
          '</span></h3><div class="names">' +
          roster(m)
            .map(
              (r) =>
                '<a class="' +
                (badge(r) ? 'isLead' : '') +
                '" href="#' +
                href(r) +
                '">' +
                r[1] +
                (r[4] && r[4] !== '进行中' ? '<small>' + r[4] + '</small>' : '') +
                '</a>',
            )
            .join('') +
          '</div></div>',
      )
      .join('') +
    '</aside><div>' +
    groups
      .map(
        (m) =>
          '<div class="team" id="m' +
          m +
          '"><div class="grouphead"><h2>' +
          roster(m)[0][0] +
          ' · ' +
          roster(m).length +
          ' 份安排<span class="leadBy">组长 ' +
          lead(m) +
          '</span></h2><p>' +
          reminders[m] +
          '</p></div><div class="teamcards">' +
          roster(m)
            .map(
              (r) =>
                '<article class="member" id="' +
                href(r) +
                '">' +
                legacyAnchor(r) +
                '<div class="line"><h2>' +
                r[1] +
                badge(r) +
                '<small>' +
                (!r[4] || r[4] === '进行中' ? r[2].length + ' 项 · ' : '') +
                (r[4] || '今日计划') +
                '</small></h2><a href="#list" class="jump">返回名单 ↑</a></div>' +
                (r[4] === '休假'
                  ? '<p class="leave">今日休假，无工作安排。</p>'
                  : '<ol>' + r[2].map((t) => '<li>' + t + '</li>').join('') + '</ol>') +
                '</article>',
            )
            .join('') +
          '</div></div>',
      )
      .join('') +
    '</div></div></main></html>';
  write('members.html', html);
}
buildMembers();
console.log(date, d.stats);
