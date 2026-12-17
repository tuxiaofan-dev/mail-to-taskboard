'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { root, site } = require('./settings.cjs');
function localDay(ms) {
  return new Date(ms + site.utcOffsetMinutes * 60000).toISOString().slice(0, 10);
}
function validDay(s) {
  return (
    /^20\d\d-\d\d-\d\d$/.test(s) &&
    Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s
  );
}
function pretty(day) {
  return day.replaceAll('-', '.') + ' 周' + '日一二三四五六'[new Date(day).getUTCDay()];
}
function switcher(days, day, today) {
  const label = (d) => (d === today ? '今天 · ' : '') + pretty(d);
  const options = days
    .map(
      (d) => '<option value="' + d + '"' + (d === day ? ' selected' : '') + '>' + label(d) + '</option>',
    )
    .join('');
  return `<label class="boardDate"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4"/></svg><span>${day === today ? '今天 ' : ''}${day.slice(5).replace('-', '.')}<em> · ${pretty(day).slice(-2)}</em></span><svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 6l5 5 5-5" stroke="currentColor" stroke-width="2" fill="none"/></svg><select aria-label="切换工作日期" onchange="const url=new window.URL(location.href);if(this.value==='${today}')url.searchParams.delete('date');else url.searchParams.set('date',this.value);if(!['#business','#staff','#all'].includes(url.hash))url.hash='';location.assign(url)">${options}</select></label>`;
}
const css = `
header .boardDate{position:relative;display:inline-flex;align-items:center;gap:7px;white-space:nowrap;flex-shrink:0;cursor:pointer;color:#086b61;background:#fff;border:1px solid #b6d7d2;border-radius:10px;padding:9px 12px;font:600 14px/20px "PingFang SC","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums}
header .boardDate em{font-style:normal;font-weight:400}
header .boardDate:hover{background:#effaf8}
header .boardDate:focus-within{outline:3px solid #80cdc2;outline-offset:2px}
header .boardDate select{position:absolute;inset:0;margin:0;opacity:0;width:100%;height:100%;min-width:0;cursor:pointer;font-size:16px}
header .boardDate+small{display:none}
@media(max-width:1050px){header .boardDate em{display:none}}
@media(max-width:780px){header .boardDate{gap:4px;padding:6px 7px;font-size:12px;margin-left:auto}}
@media(max-width:410px){header .boardDate svg:first-child{display:none}header .brand img{width:96px}}
@media(max-width:365px){header .brand span{display:none}}
@media print{header .boardDate{display:none}header .boardDate+small{display:block}}
`;
function empty(day, today) {
  const title = day === today ? '今天的工作安排尚未发布' : '这一天没有工作记录';
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${site.name}工作看板 · ${day}</title><style>body{background:#f2f6f8;color:#173549;font:15px/1.6 system-ui;margin:0}main{max-width:1120px;margin:auto;padding:18px 4%}header,.brand{display:flex;align-items:center;justify-content:space-between;gap:10px}img{width:130px}section{text-align:center;background:white;border-radius:18px;margin:34px auto;padding:90px 12px}h1{font-size:23px}p{color:#587381}button{border:0;border-radius:10px;padding:10px 18px;color:white;background:#08766a;cursor:pointer}</style><main><header><b class="brand"><img src="${root}auth/mark.svg" alt="工作看板"><span>${site.name}</span></b><small>${pretty(day)}</small></header><section><h1>${title}</h1><p>可在右上角选择其他日期查看工作安排。</p><button onclick="location.reload()">刷新看板</button></section></main></html>`;
}
async function edition(dir, day) {
  const manual = path.join(dir, 'archive', day);
  let hasManual = false;
  try {
    hasManual = (await fs.stat(manual)).isDirectory();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const root = path.join(dir, 'automatic');
  try {
    const dest = await fs.readlink(path.join(root, 'archive', day));
    const name = path.basename(dest);
    if (dest === '../versions/' + name && name.startsWith(day + '-') && /^[a-z0-9_-]+$/.test(name)) {
      const folder = path.join(root, 'versions', name);
      if (hasManual) {
        const marker = JSON.parse(await fs.readFile(path.join(folder, 'revision.json'), 'utf8'));
        const hash = require('node:crypto')
          .createHash('sha256')
          .update(await fs.readFile(path.join(manual, 'index.html')))
          .digest('hex');
        if (marker.base !== hash) return { folder: manual, version: 'manual' };
      }
      return { folder, version: name };
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return hasManual ? { folder: manual, version: 'manual' } : { folder: null, version: 'empty' };
}
async function board(dir, file, requested, ms) {
  const today = localDay(ms),
    day = requested || today;
  const available = [];
  for (const base of [path.join(dir, 'archive'), path.join(dir, 'automatic/archive')]) {
    try {
      const entries = await fs.readdir(base, { withFileTypes: true });
      for (const e of entries)
        if ((e.isDirectory() || e.isSymbolicLink()) && validDay(e.name) && e.name <= today)
          available.push(e.name);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  const days = [...new Set([today, day, ...available])].sort().reverse();
  const { folder, version } = await edition(dir, day);
  const source = folder ? await fs.readFile(path.join(folder, file), 'utf8') : empty(day, today);
  return source
    .replace(
      '</title>',
      '</title><meta name="mtb-version" content="' + (today === day ? version : '') + '">',
    )
    .replace('</style>', css + '</style>')
    .replace(
      /<small>([^<]+)<\/small><\/header>/,
      (_, v) => switcher(days, day, today) + '<small>' + v + '</small></header>',
    );
}
module.exports = { edition, board, localDay, validDay };
