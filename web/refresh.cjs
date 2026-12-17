'use strict';
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { localDay } = require('./calendar.cjs');

const { site } = require('./settings.cjs');
function owner(opts, session) {
  return !!(session?.viewer && opts.refresh?.hashes.includes(session.viewer));
}
function state(opts, session) {
  if (!owner(opts, session)) return null;
  const day = localDay(opts.now);
  const read = (name) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(opts.refresh.dir, name + '.json'), 'utf8'));
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  };
  const done = read('done'),
    ready = read('ready'),
    request = read('request');
  const active = ready || request;
  if (active) {
    if (active.day !== day || opts.now - active.at > 30 * 60000)
      return { busy: false, error: true, text: '上次查收未完成，请重新查收。' };
    return { busy: true, text: ready ? '正在解析新计划并更新看板…' : '正在核对今天的组长邮件…' };
  }
  if (!done || done.day !== day) return { busy: false, text: '' };
  const prefix = new Date(done.at + site.utcOffsetMinutes * 60000).toISOString().slice(11, 16) + ' · ';
  const groups = (items) =>
    opts.leaders
      .filter((r) => items?.includes(r.group))
      .map((r) => r.group)
      .join('、');
  const updated = groups(done.updated),
    review = groups(done.review);
  const messages = {
    scan: '查收失败，已保留原看板，请稍后重试。',
    publish: '更新失败，已保留原看板，请稍后重试。',
  };
  const text =
    messages[done.error] ||
    [updated && updated + '已更新', review && review + '需复核，未替换原计划']
      .filter(Boolean)
      .join('。') ||
    '没有新的日计划，原看板未变。';
  return { busy: false, error: !!done.error || !!review, text: prefix + text };
}
function submit(opts, session) {
  if (!owner(opts, session)) return 403;
  const { dir } = opts.refresh;
  const current = state(opts, session);
  if (current.busy) return 409;
  const target = path.join(dir, 'request.json');
  const data = { day: localDay(opts.now), at: opts.now, id: crypto.randomBytes(16).toString('hex') };
  const tmp = path.join(dir, '.' + data.id);
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    fs.chmodSync(tmp, 0o640);
    fs.linkSync(tmp, target);
    return 202;
  } catch (e) {
    if (e.code === 'EEXIST') return 409;
    throw e;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
module.exports = { state, submit, owner };
