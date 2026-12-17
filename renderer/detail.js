const leadNames = new Set(D.mail.map((x) => x[1]));
const leadBadge = (name) => (leadNames.has(name) ? '<span class="leadTag">组长</span>' : '');
const $ = (id) => document.getElementById(id),
  esc = (x) => String(x).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
for (let k of ['lead', 'note', 'scope', 'who']) $(k).textContent = D[k];
$('metrics').innerHTML = D.stats.map(([n, t]) => '<div><b>' + n + '</b>' + t + '</div>').join('');
$('focus').innerHTML = D.focus
  .map(
    ([t, p, a, s], i) =>
      '<article><h3><span>0' +
      (i + 1) +
      '</span>' +
      esc(t) +
      '</h3><p>' +
      esc(p) +
      '</p><b>' +
      esc(a) +
      '</b><small>' +
      esc(s) +
      '</small><button data-pick="' +
      i +
      '">查看相关分工 ↓</button></article>',
  )
  .join('');
for (let g of new Set(D.rows.map((r) => r[0]))) $('group').add(new Option(g, g));

const statusOf = (r) => r[4] || '今日计划',
  inDay = (r) => ['今日计划', '进行中'].includes(statusOf(r));
const day = D.rows.filter(inDay);
if (
  day.filter((r) => r[1] !== '组内任务').length !== D.stats[1][0] ||
  day.flatMap((r) => r[2]).length !== D.stats[2][0] ||
  new Set(D.rows.map((r) => r[0] + r[1])).size !== D.rows.length
)
  throw Error('核对分工');
function draw() {
  const q = $('query').value.trim().toLowerCase(),
    g = $('group').value,
    st = $('status').value;
  let list = D.rows.filter(
    (r) =>
      (!g || g === r[0]) &&
      (!st || st === statusOf(r)) &&
      [...r.slice(0, 3), ...D.mail[r[3]], leadNames.has(r[1]) ? '组长' : '']
        .join(' ')
        .toLowerCase()
        .includes(q),
  );
  $('title').textContent = D.title + ' · ' + list.length + ' 份';
  const today = list.filter(inDay);
  $('summary').textContent =
    '当前范围内有 ' +
    today.filter((r) => r[1] !== '组内任务').length +
    ' 人有明确分工，共 ' +
    today.flatMap((r) => r[2]).length +
    ' 条计划。' +
    (list.length !== today.length
      ? '另列 ' + (list.length - today.length) + ' 人，未计入当日计划。'
      : '');
  $('empty').hidden = list.length > 0;
  $('rows').innerHTML = list
    .map((r) => {
      const [team, person, items, m] = r,
        st = statusOf(r),
        hold = !inDay(r);
      return (
        '<div class="row"><div><span class="tag ' +
        (hold ? 'warm' : '') +
        '">' +
        esc(team) +
        '</span></div><strong><button data-employee="' +
        D.rows.indexOf(r) +
        '">' +
        esc(person) +
        '</button>' +
        leadBadge(person) +
        '<span class="status ' +
        (hold ? 'hold' : st === '进行中' ? 'live' : '') +
        '">' +
        st +
        '</span></strong><div>' +
        (hold
          ? '<p>今日休假，无工作安排。</p>'
          : items.map((s, i) => '<p data-n="' + (i + 1) + '.">' + esc(s) + '</p>').join('')) +
        '</div><div class="by"><small>组长 · ' +
        esc(D.mail[m][1]) +
        '</small><a href="#m' +
        m +
        '">' +
        D.mail[m][0] +
        ' ↘</a>' +
        '</div></div>'
      );
    })
    .join('');
}
function clearAll() {
  $('query').value = $('group').value = $('status').value = '';
  draw();
}
$('query').oninput = $('group').onchange = $('status').onchange = draw;
$('reset').onclick = clearAll;
document.querySelectorAll('[data-pick]').forEach(
  (el) =>
    (el.onclick = () => {
      clearAll();
      $('query').value = D.focus[el.dataset.pick][4];
      draw();
      $('team').scrollIntoView();
    }),
);
draw();
