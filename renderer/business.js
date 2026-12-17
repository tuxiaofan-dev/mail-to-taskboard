const projectButtons = [...document.querySelectorAll('[data-area]')];
function areaFilter(area) {
  const h = document.querySelector('.sheet h2');
  if (h)
    h.textContent = area || document.querySelectorAll('.project').length < 3 ? '重点工作' : '三项重点';
  projectButtons.forEach((btn) => btn.setAttribute('aria-pressed', String(btn.dataset.area === area)));
  document
    .querySelectorAll('.project')
    .forEach((el) => (el.hidden = !!area && !el.dataset.areas.split(' ').includes(area)));
  document
    .querySelectorAll('.sheet')
    .forEach((el) => (el.hidden = !el.querySelector('.project:not([hidden])')));
  document.getElementById('showing').textContent = area
    ? '与' + area + '相关的工作 · ' + document.querySelectorAll('.project:not([hidden])').length + ' 项'
    : '今日工作安排';
}
projectButtons.forEach((btn) => (btn.onclick = () => areaFilter(btn.dataset.area)));
