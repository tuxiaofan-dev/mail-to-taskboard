const personArea = $('card'),
  picker = $('choose'),
  people = $('directory'),
  search = $('lookup');
let current = 0;
function exportPage(title, body, css, script = '') {
  const html =
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
    esc(title) +
    '</title><style>' +
    css +
    '</style><main>' +
    body +
    '</main>' +
    (script ? '<script>' + script + '<\/script>' : '') +
    '</html>';
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = title + '.html';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
const headerClean = () => {
  let h = document.querySelector('header').cloneNode(true);
  h.querySelector('.tabs').remove();
  h.querySelector('.boardDate')?.remove();
  return h.outerHTML;
};
function saveBusiness() {
  const snapshot = $('business').cloneNode(true);
  snapshot.querySelector('.save').remove();
  snapshot.querySelectorAll('[hidden]').forEach((n) => (n.hidden = false));
  snapshot
    .querySelectorAll('[data-area]')
    .forEach((n) => n.setAttribute('aria-pressed', String(!n.dataset.area)));
  if (snapshot.querySelector('.sheet h2'))
    snapshot.querySelector('.sheet h2').textContent =
      snapshot.querySelectorAll('.project').length >= 3 ? '三项重点' : '重点工作';
  snapshot.querySelector('#showing').textContent = '今日工作安排';
  exportPage(
    D.brand + '今日重点-' + D.stamp,
    headerClean() + snapshot.innerHTML,
    $('theme').textContent,
    $('filterscript').textContent,
  );
}
function saveStaff() {
  const snapshot = personArea.cloneNode(true);
  snapshot.querySelector('.sourceline').remove();
  exportPage(
    D.rows[current][1] + '-工作安排-' + D.stamp,
    headerClean() + snapshot.innerHTML,
    $('theme').textContent + ' main{max-width:790px}',
  );
}
const reminders = D.reminders;
function cardOf(i) {
  const r = D.rows[i],
    [team, name, items, m] = r,
    st = statusOf(r),
    active = inDay(r),
    vac = st === '休假';
  const itemsHTML = items
    .map(
      (line, j) =>
        '<li><span class="idx">' +
        String(j + 1).padStart(2, '0') +
        '</span><div><h3>' +
        esc(labels[i].split('|')[j]) +
        '</h3><p>' +
        esc(line) +
        '</p></div></li>',
    )
    .join('');
  const note = '邮件注明休假，当天未安排任务。';
  return (
    '<article class="person"><div class="person-head">' +
    $('wave').innerHTML +
    '<div><small>' +
    esc(team) +
    '　/　' +
    (name === '组内任务' ? '未单列执行人' : active ? '今日任务' : '人员安排') +
    '</small><h2><span class="personName">' +
    esc(name) +
    '</span>' +
    leadBadge(name) +
    '</h2></div><div class="number">' +
    (active ? '<b>' + items.length + '</b>项' : '') +
    '<em>' +
    esc(st) +
    '</em></div></div>' +
    (!active
      ? '<div class="assignment special"><b>' + '今日安排' + '</b><span>' + note + '</span></div>'
      : '') +
    (vac ? '' : '<ol class="todo">' + itemsHTML + '</ol>') +
    (reminders[m] && !vac
      ? '<div class="assignment"><b>下班前</b><span>' +
        reminders[m].replace('下班前', '') +
        '</span></div>'
      : '') +
    '<div class="sourceline"><a href="#m' +
    m +
    '">查看全组分工 · ' +
    D.mail[m][0] +
    ' ↗</a><span>' +
    (active
      ? D.pretty + ' · ' + (st === '进行中' ? '邮件标注进行中' : '以实际交付为准')
      : '不计入当日任务数') +
    '</span></div></article>'
  );
}
const personKey = (i) => D.links?.[i] ?? i;
/*GROUPS*/
const roster = D.rows.map((r, i) => ({ i, name: r[1], unit: r[0], active: inDay(r) }));
const groups = [...new Set(roster.map((x) => x.unit))];
for (const unit of groups) {
  const members = roster.filter((x) => x.unit === unit),
    group = document.createElement('optgroup');
  const lead = D.mail[D.rows[members[0].i][3]][1];
  group.label = unit + ' · 组长 ' + lead;
  const box = document.createElement('div');
  box.className = 'unit' + (members[0].active ? '' : ' hold');
  box.innerHTML =
    '<h3>' +
    esc(unit) +
    '<span class="leadBy">组长 ' +
    esc(lead) +
    '</span></h3><div class="names"></div>';
  for (const { i, name } of members) {
    group.append(new Option(name + (name === lead ? '（组长）' : '') + ' · ' + D.rows[i][0], i));
    const b = document.createElement('button');
    b.textContent = name;
    b.dataset.person = i;
    if (name === lead) b.classList.add('isLead');
    if (!inDay(D.rows[i])) {
      b.classList.add('other');
      b.innerHTML += '<small>' + statusOf(D.rows[i]) + '</small>';
    }
    b.onclick = () => {
      goStaff(i);
      focusCard();
    };
    box.lastChild.append(b);
  }
  picker.append(group);
  people.append(box);
}
function showPerson(i) {
  document
    .querySelectorAll('.saveperson')
    .forEach(
      (b) =>
        (b.lastChild.textContent = D.rows[i][1] === '组内任务' ? '保存组内任务页' : '保存个人任务页'),
    );
  current = i;
  picker.value = i;
  personArea.innerHTML = cardOf(i);
  people
    .querySelectorAll('button')
    .forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.person === i)));
  document.querySelectorAll('.saveperson').forEach((b) => (b.disabled = false));
}
function onSearch() {
  const q = search.value.trim();
  const visible = roster.filter(
    (x) => x.name.includes(q) || x.unit.includes(q) || ('组长 ' + D.mail[D.rows[x.i][3]][1]).includes(q),
  );
  people
    .querySelectorAll('button')
    .forEach((b) => (b.hidden = !visible.some((x) => x.i === +b.dataset.person)));
  people.querySelectorAll('.unit').forEach((u) => (u.hidden = !u.querySelector('button:not([hidden])')));
  $('noName').hidden = !!visible.length;
  if (visible.length && !visible.some((x) => x.i === current)) goStaff(visible[0].i);
  if (!visible.length) {
    personArea.innerHTML =
      '<div class="person" style="padding:32px"><h2>没有匹配的成员</h2><p>请检查姓名或输入其他小组名称。</p><button id="undo">显示全部成员</button></div>';
    $('undo').onclick = () => {
      search.value = '';
      onSearch();
      search.focus();
    };
    document.querySelectorAll('.saveperson').forEach((b) => (b.disabled = true));
  } else showPerson(current);
}
function focusCard() {
  const target = document.querySelector('.content');
  if (window.innerWidth <= 780 || target.getBoundingClientRect().top < 0)
    target.scrollIntoView({ block: 'start' });
}
$('backlist').onclick = () => {
  search.value = '';
  onSearch();
  window.scrollTo(0, 0);
};
function goStaff(i) {
  if ($('staff').hidden) {
    location.hash = 'person-' + personKey(i);
    return;
  }
  history.replaceState(null, '', '#person-' + personKey(i));
  showPerson(i);
}
picker.onchange = () => {
  const n = +picker.value;
  search.value = '';
  onSearch();
  goStaff(n);
};
search.oninput = onSearch;
$('rows').addEventListener('click', (e) => {
  const b = e.target.closest('[data-employee]');
  if (b) {
    search.value = '';
    onSearch();
    goStaff(+b.dataset.employee);
  }
});
document.querySelectorAll('.saveperson').forEach((b) => (b.onclick = saveStaff));
$('savebusiness').onclick = saveBusiness;
function route() {
  const key = location.hash.slice(1),
    dest =
      key === 'business'
        ? 'business'
        : key === 'all'
          ? 'all'
          : /^m[0-9]+$/.test(key) && sourceOrder.includes(Number(key.slice(1)))
            ? 'mailroom'
            : 'staff';
  for (const pane of ['staff', 'business', 'all', 'mailroom']) $(pane).hidden = pane !== dest;
  document
    .querySelectorAll('.tabs a')
    .forEach((a) =>
      a.setAttribute(
        'aria-current',
        a.hash === '#' + (dest === 'mailroom' ? 'all' : dest) ? 'page' : 'false',
      ),
    );
  if (dest === 'staff') {
    const old = D.legacy?.[key.slice(7)];
    const selected = old
      ? D.rows.findIndex((r) => r[0] === old[0] && r[1] === old[1])
      : D.links
        ? D.links.indexOf(key.slice(7))
        : Number(key.split('-')[1]);
    if (key.startsWith('person-') && roster[selected]) {
      search.value = '';
      onSearch();
      showPerson(selected);
    } else {
      search.value = '';
      onSearch();
      showPerson(current);
    }
  }
  if (dest === 'mailroom') openGroup(Number(key.slice(1)));
  if (key.startsWith('person-')) focusCard();
  else window.scrollTo(0, 0);
}
window.addEventListener('hashchange', route);
document.querySelectorAll('.tabs a').forEach((a) =>
  a.addEventListener('click', (e) => {
    if (a.hash === location.hash) {
      e.preventDefault();
      route();
    }
  }),
);
showPerson(0);
route();
