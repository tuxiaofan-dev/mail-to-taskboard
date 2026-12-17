const groupMembers = (m) => D.rows.filter((r) => r[3] === m);
const sectionName = (m) => groupMembers(m)[0][0];
const memberLinks = (m) =>
  groupMembers(m)
    .map(
      (r) =>
        '<a href="#person-' +
        personKey(D.rows.indexOf(r)) +
        '" class="' +
        (!inDay(r) ? 'off' : '') +
        '">' +
        esc(r[1]) +
        leadBadge(r[1]) +
        (!inDay(r) ? ' · ' + statusOf(r) : '') +
        '</a>',
    )
    .join('');
const sourceOrder = D.mail.map((_, i) => i);
$('sources').innerHTML = sourceOrder
  .map((m) => {
    const [time, name, title] = D.mail[m];
    return (
      '<article class="source"><div><time>' +
      time +
      '</time><span class="sender">发件人 · 组长 ' +
      esc(name) +
      '</span></div><a class="topic" href="#m' +
      m +
      '">' +
      esc(sectionName(m)) +
      ' · ' +
      '查看全组任务' +
      ' ↗<br><small>' +
      esc(title) +
      '</small></a><div class="members">' +
      memberLinks(m) +
      '</div></article>'
    );
  })
  .join('');
function openGroup(m) {
  const [time, from, subject] = D.mail[m],
    rows = groupMembers(m),
    daily = rows.filter(inDay);
  const count =
    daily.length +
    ' 份安排 · ' +
    daily.flatMap((r) => r[2]).length +
    ' 项任务' +
    (rows.length > daily.length ? ' · ' + (rows.length - daily.length) + ' 人休假' : '');
  $('mailroom').innerHTML =
    '<nav class="teamnav" aria-label="按组查看">' +
    sourceOrder
      .map(
        (j) =>
          '<a href="#m' +
          j +
          '" aria-current="' +
          (j === m ? 'page' : 'false') +
          '">' +
          esc(sectionName(j)) +
          '</a>',
      )
      .join('') +
    '</nav>' +
    '<div class="grouphead" id="m' +
    m +
    '"><h1>' +
    esc(sectionName(m)) +
    ' · 组内分工' +
    '<span class="leadBy">组长 ' +
    esc(from) +
    '</span></h1><p>' +
    count +
    '</p><div class="members">' +
    memberLinks(m) +
    '</div></div>' +
    '<div class="teamcards">' +
    rows
      .map((r) => {
        const i = D.rows.indexOf(r),
          status = inDay(r) ? r[2].length + ' 项 · ' + statusOf(r) : statusOf(r);
        return (
          '<article class="member"><div class="line"><h2>' +
          esc(r[1]) +
          leadBadge(r[1]) +
          '<small>' +
          status +
          '</small></h2><a class="jump" href="#person-' +
          personKey(i) +
          '">' +
          (r[1] === '组内任务' ? '组内任务卡' : '个人任务卡') +
          ' →</a></div>' +
          (inDay(r)
            ? '<ol>' + r[2].map((t) => '<li>' + esc(t) + '</li>').join('') + '</ol>'
            : '<p class="leave">今日休假，无工作安排。</p>') +
          '</article>'
        );
      })
      .join('') +
    '</div>' +
    (reminders[m]
      ? '<p class="assignment"><b>下班前</b><span>' + reminders[m].replace('下班前', '') + '</span></p>'
      : '') +
    '<footer><span>来源　' +
    time +
    '　发件人 · 组长 ' +
    esc(from) +
    '　' +
    esc(subject) +
    '</span><a href="#staff">查看全部成员 ↑</a></footer>';
}
