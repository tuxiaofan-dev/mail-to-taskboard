'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const refreshJobs = require('./refresh.cjs');
const { localDay, edition } = require('./calendar.cjs');
const hash = (text) => crypto.createHash('sha256').update(text.toLowerCase()).digest('hex');
const { site, root } = require('./settings.cjs');
const time = (ms) => new Date(ms + site.utcOffsetMinutes * 60000).toISOString().slice(11, 16);
const esc = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const cache = path.resolve('.runtime/transient/results/latest.json');

function validate(list) {
  if (!Array.isArray(list) || !list.length) throw Error('Invalid roster');
  const identities = new Set(),
    groups = new Set(),
    addresses = new Set();
  for (const row of list) {
    if (
      !row.group ||
      !row.leader ||
      !Array.isArray(row.hashes) ||
      groups.has(row.group) ||
      addresses.has(row.email) ||
      !/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(row.email)
    )
      throw Error('Invalid roster entry');
    groups.add(row.group);
    addresses.add(row.email);
    for (const id of row.hashes) {
      if (!/^[a-f0-9]{64}$/.test(id) || identities.has(id)) throw Error('Invalid identity');
      identities.add(id);
    }
  }
  return list;
}
async function published(folder) {
  if (!folder) return new Map();
  try {
    const src = await fs.promises.readFile(path.join(folder, 'index.html'), 'utf8');
    const data = JSON.parse(src.split('const D=')[1].split(';\n')[0]);
    const teams = new Map();
    for (const r of data.rows) {
      const [stamp, name] = data.mail[r[3]];
      if (/^\d\d:\d\d$/.test(stamp)) teams.set(r[0], name);
    }
    return teams;
  } catch {
    return new Map();
  }
}
async function check({ dir, leaders, now, filename = cache }) {
  const day = localDay(now);
  const { folder, version } = await edition(dir, day);
  const manual = await published(folder);
  let warnings = {};
  if (version !== 'manual') {
    try {
      const data = JSON.parse(
        await fs.promises.readFile(path.join(dir, 'automatic/status.json'), 'utf8'),
      );
      if (data.day === day) warnings = data.warnings || {};
    } catch {}
  }
  let last;
  try {
    last = JSON.parse(await fs.promises.readFile(filename, 'utf8'));
  } catch {}
  const usable =
    last?.day === day &&
    Number.isSafeInteger(last.at) &&
    last.at <= now &&
    localDay(last.at) === day &&
    leaders.every((r) => ['received', 'uncertain', 'missing'].includes(last.results?.[hash(r.email)]));
  const complete = usable && leaders.every((r) => last.results[hash(r.email)] === 'received');
  const fresh =
    usable && (complete || now - last.at <= Math.max(720000, (site.intervalSeconds || 300) * 2400));
  const rows = leaders.map((r) => {
    const synced = usable ? last.results[hash(r.email)] : null;
    const onBoard = manual.get(r.group) === r.leader;
    const warning = ['retry', 'review'].includes(warnings[r.group]) ? warnings[r.group] : '';
    const status =
      onBoard || warning || synced === 'received'
        ? 'received'
        : fresh && synced === 'missing'
          ? 'missing'
          : 'unknown';
    return { ...r, status, onBoard, warning };
  });
  return {
    day,
    rows,
    version,
    brief: warnings._brief,
    checked: fresh ? time(last.at) : '',
    last: usable ? time(last.at) : '',
  };
}
function summary({ rows, checked, last, brief }, job = null) {
  const received = rows.filter((r) => r.status === 'received');
  const missing = rows.filter((r) => r.status === 'missing'),
    unknown = rows.filter((r) => r.status === 'unknown');
  const waiting = received.filter((r) => !r.onBoard || r.warning);
  const text = missing.length
    ? '未提交 ' + missing.length + ' 组'
    : unknown.length
      ? '待核对 ' + unknown.length + ' 组'
      : '已收齐';
  const stamp = checked
    ? '邮箱核对 ' + checked
    : last
      ? '上次核对 ' + last + '，同步延迟'
      : '按已发布计划统计';
  const pending =
    (waiting.length ? ' · ' + waiting.length + ' 组待更新任务' : '') +
    (brief ? ' · 部门重点待更新' : '');
  const button = job
    ? '<button type="button" class="mtbRefresh" ' +
      (job.busy ? 'disabled aria-busy="true"' : '') +
      ' title="查收今天的修订版，核验通过后更新任务"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 10a8 8 0 1 0-1 7M20 4v6h-6"/></svg>' +
      (job.busy ? '查收中…' : '重新查收') +
      '</button>'
    : '';
  const feedback = job
    ? '<div class="mtbFeedback' +
      (job.error ? ' warn' : '') +
      '" role="status">' +
      esc(job.text) +
      '</div>'
    : '';
  const title =
    '<summary><strong>日计划</strong><b>' +
    received.length +
    ' / ' +
    rows.length +
    ' 组已收</b><span>' +
    text +
    '</span><small>' +
    stamp +
    pending +
    button +
    '</small></summary>';
  const flags = missing.length
    ? '<p class="mtbMissing">' +
      missing.map((r) => '<span>' + esc(r.group) + ' · ' + esc(r.leader) + ' 未提交</span>').join('') +
      '</p>'
    : '';
  const label = (r) =>
    r.warning
      ? (r.onBoard ? '保留上版，' : '已收信，') + (r.warning === 'review' ? '待复核' : '稍后重试')
      : r.onBoard
        ? '已提交'
        : '已收信，待更新';
  const list = rows
    .map(
      (r) =>
        '<div class="mtbFlag ' +
        (r.warning ? 'review' : r.status) +
        '"><span>' +
        esc(r.group) +
        ' · ' +
        esc(r.leader) +
        '</span><b>' +
        (r.status === 'missing' ? '未提交' : r.status === 'unknown' ? '待核对' : label(r)) +
        '</b></div>',
    )
    .join('');
  return (
    '<div class="mtbBox ' +
    (missing.length ? 'late' : unknown.length ? 'pending' : 'done') +
    '"><details>' +
    title +
    '<div class="mtbList">' +
    list +
    '</div></details>' +
    flags +
    feedback +
    '</div>'
  );
}
function reminder(state, session) {
  const mine = state.rows.find((r) => r.hashes.includes(session.viewer));
  if (!mine || mine.status !== 'missing') return null;
  const popup = session.notified !== state.day;
  if (popup) session.notified = state.day;
  return {
    popup,
    message:
      '截至今天 ' +
      state.checked +
      '，尚未收到您负责的' +
      mine.group +
      '日计划邮件。请使用登记的组长邮箱发送。若刚刚发出，请等下一次核对，无需重复发送。',
  };
}
async function status(opts, session, internalView) {
  const state = await check(opts);
  return {
    day: state.day,
    version: state.version,
    html: internalView ? summary(state, refreshJobs.state(opts, session)) : '',
    notice: reminder(state, session),
  };
}
const style = `
#mtbReceipts{margin:0 0 14px;color:#28495b;font-size:14px}
#mtbReceipts[hidden],#mtbReceipts:empty,main:has(#business:not([hidden])) #mtbReceipts{display:none}
.mtbBox{background:#fff;border:1px solid #d9e4e7;border-radius:13px;padding:10px 17px}
.mtbBox summary{display:flex;align-items:center;gap:12px;cursor:pointer;list-style:none;flex-wrap:wrap}
.mtbBox summary::-webkit-details-marker{display:none}
.mtbBox summary:after{content:'⌄';font-size:18px;line-height:1;color:#466675;margin-left:2px}
.mtbBox details[open] summary:after{transform:rotate(180deg)}
.mtbBox summary b{color:#106b60;font-size:14px}
.mtbBox summary span{font-size:12px;background:#e4f6f0;padding:2px 9px;border-radius:6px;color:#116854;font-weight:600}
.mtbRefresh{display:inline-flex;align-items:center;gap:5px;margin-left:10px;vertical-align:middle;background:#f2faf8;border:1px solid #a3d4cb;color:#08695f;border-radius:8px;font:600 13px/18px system-ui;padding:6px 11px;cursor:pointer;white-space:nowrap}
.mtbRefresh:hover,.mtbRefresh:focus-visible{background:#dff5ee;color:#04564d}
.mtbRefresh:disabled{cursor:wait;opacity:.75}
.mtbRefresh:disabled svg{animation:mtbSpin 1.2s linear infinite}
@keyframes mtbSpin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.mtbRefresh:disabled svg{animation:none}}
.mtbFeedback:not(:empty){font-size:13px;color:#13665b;margin-top:8px;line-height:1.6}
.mtbFeedback.warn{color:#93480a}
.mtbBox summary small{display:flex;align-items:center;flex-wrap:wrap;row-gap:5px;font-size:12px;color:#566f7c;margin:0 0 0 auto}
.mtbBox.pending summary span{color:#7f540b;background:#fff2d4}
.mtbBox.late{border-color:#ecb6b6}
.mtbBox.late summary span,.mtbMissing span,.mtbFlag.missing{background:#fff0f0;color:#af2027}
.mtbMissing{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0 0}
.mtbBox details[open]+.mtbMissing{display:none}
.mtbMissing span{font-weight:600;border-radius:7px;padding:5px 10px}
.mtbList{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:7px;margin-top:12px}
.mtbFlag{display:flex;justify-content:space-between;align-items:center;gap:8px;border-radius:7px;font-size:13px;padding:8px 10px;color:#295c57;background:#eff8f6}
.mtbFlag.review{background:#fff2d4;color:#7f540b}
.mtbFlag.unknown{background:#f2f4f6;color:#586e79}
#mtbAlert{background:white;color:#183547;border:none;border-radius:17px;max-width:min(390px,90vw);padding:26px;box-sizing:border-box;box-shadow:0 20px 50px #182f4130}
#mtbAlert::backdrop{background:#0b243c65}
#mtbAlert h2{color:#ac232b;font:600 20px/1.4 system-ui;margin:0}
#mtbAlert p{color:#314e5e;font:15px/1.8 system-ui;margin:14px 0 22px}
#mtbAlert button{cursor:pointer;background:#086d62;color:white;display:block;margin-left:auto;font-size:15px;border:0;padding:10px 22px;border-radius:9px}
@media(max-width:600px){.mtbRefresh{margin-left:auto;min-height:36px}.mtbBox{padding:10px 12px}.mtbBox summary{gap:5px 10px}.mtbBox summary small{width:100%;order:4}.mtbBox summary:after{margin-left:auto}.mtbMissing span{font-size:13px}}
@media print{#mtbReceipts,#mtbAlert{display:none}}
`;
function clientSide() {
  const box = document.getElementById('mtbReceipts'),
    dialog = document.getElementById('mtbAlert');
  const day = dialog.dataset.day;
  const show = (notice) => {
    if (!notice) {
      if (dialog.open) dialog.close();
      return;
    }
    if (notice.popup && !dialog.open) {
      dialog.querySelector('p').textContent = notice.message;
      dialog.showModal();
    }
  };
  dialog.querySelector('button').onclick = () => dialog.close();
  if (dialog.dataset.notice) show({ message: dialog.dataset.notice, popup: true });
  let running = false,
    posting = false,
    timer;
  function schedule(delay) {
    clearTimeout(timer);
    timer = setTimeout(sync, delay ?? (box?.querySelector('.mtbRefresh:disabled') ? 3000 : 60000));
  }
  function error(message) {
    const out = box?.querySelector('.mtbFeedback');
    if (out) {
      out.classList.add('warn');
      out.textContent = message;
    }
  }
  if (box)
    box.addEventListener('click', async (e) => {
      const button = e.target.closest('.mtbRefresh');
      if (!button) return;
      e.preventDefault();
      e.stopPropagation();
      if (posting || button.disabled) return;
      posting = true;
      button.disabled = true;
      clearTimeout(timer);
      const out = box.querySelector('.mtbFeedback');
      out.classList.remove('warn');
      out.textContent = '正在提交查收请求…';
      try {
        const res = await fetch(dialog.dataset.root + 'auth/refresh', {
          method: 'POST',
          cache: 'no-store',
          headers: { 'X-MTB-View': 'board', 'X-MTB-Day': day },
        });
        if (res.status === 401) {
          location.reload();
          return;
        }
        if (![202, 409].includes(res.status)) throw Error();
        delete box.dataset.previous;
        schedule(200);
      } catch {
        error('暂时无法确认查收状态，请稍后重试。');
        button.disabled = false;
        schedule(5000);
      } finally {
        posting = false;
      }
    });

  async function sync() {
    if (document.hidden || running || posting) {
      schedule();
      return;
    }
    running = true;
    try {
      const r = await fetch(dialog.dataset.root + 'auth/receipts?view=' + (box ? 'team' : 'private'), {
        cache: 'no-store',
        headers: { 'X-MTB-View': 'board' },
      });
      if (r.status === 401) {
        if (box?.querySelector('.mtbRefresh:disabled')) location.reload();
        return;
      }
      if (!r.ok) return;
      const result = await r.json();
      if (posting) return;
      const version = document.querySelector('meta[name="mtb-version"]')?.content;
      if (result.day !== day || (version && result.version && version !== result.version)) {
        location.reload();
        return;
      }
      if (box && result.html) {
        const open = box.querySelector('details')?.open;
        if (box.dataset.previous !== result.html) {
          box.innerHTML = result.html;
          if (open) box.querySelector('details').open = true;
          box.dataset.previous = result.html;
        }
      }
      show(result.notice);
    } catch {
      if (box?.querySelector('.mtbRefresh:disabled')) error('正在重新获取查收状态…');
    } finally {
      running = false;
      if (!posting) schedule();
    }
  }
  schedule();
  document.addEventListener('visibilitychange', sync);
}
async function decorate(html, opts, session, internalView) {
  const state = await status(opts, session, internalView);
  const box = internalView ? '<div id="mtbReceipts">' + state.html + '</div>' : '';
  const message = state.notice?.popup ? esc(state.notice.message).replaceAll('"', '&quot;') : '';
  const notice =
    '<dialog id="mtbAlert" aria-labelledby="mtbTitle" data-root="' +
    root +
    '" data-day="' +
    state.day +
    '" data-notice="' +
    message +
    '"><h2 id="mtbTitle">日计划提交提醒</h2><p></p><button type="button">我知道了</button></dialog>';
  return html
    .replace('</style>', '</style><style>' + style + '</style>')
    .replace('</header>', '</header>' + box)
    .replace('</main>', () => '</main>' + notice + '<script>(' + clientSide.toString() + ')()</script>');
}
module.exports = { validate, check, summary, reminder, status, decorate, hash };
