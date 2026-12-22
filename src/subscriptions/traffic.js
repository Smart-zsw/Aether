/**
 * 流量与到期。来源按优先级：手动设置 → 下载响应头 subscription-userinfo → 信息文字，即信息条目的名称与 Surge 写法订阅 [Panel] 中的文字
 * （如「剩余流量：188.15 GB」「Traffic: 100 GB | 1000 GB」「上传流量：1GB」「套餐流量：200GB」「到期时间：2027-01-21 13:57:52」「套餐到期：长期有效」）。
 * 已用量为上传与下载之和，没有时由总量减剩余量得出。都没有到期信息时视为长期有效，并标记为推测，用户可在订阅设置中修改。
 */

const UNIT = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4, P: 1024 ** 5 };
const NUM = '(\\d+(?:\\.\\d+)?)\\s*([KMGTP])i?B?';
const size = (n, u) => Math.round(parseFloat(n) * UNIT[u.toUpperCase()]);

const PAIR = '\\s*[|/／]\\s*' + NUM;
const RE_USED_TOTAL = new RegExp('(?:traffic|流量|已用|used)\\D*?' + NUM + PAIR, 'i');
const RE_REMAIN = new RegExp('(?:剩余|剩餘|remain\\w*)\\D*?(?:\\d+(?:\\.\\d+)?\\s*%\\s*)?' + NUM + '(?:' + PAIR + ')?', 'i');
const RE_UP = new RegExp('(?:上传流量|上傳流量|upload)\\D*?' + NUM, 'i');
const RE_DOWN = new RegExp('(?:下载流量|下載流量|download)\\D*?' + NUM, 'i');
const RE_TOTAL = new RegExp('(?:总流量|總流量|套餐流量|total)\\D*?' + NUM, 'i');
const RE_EXPIRE_WORD = /(到期|过期|過期|有效期|expire)/i;
const RE_DATE = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:\D+(\d{1,2}):(\d{2}))?/;
const RE_LONG = /(长期|長期|永久|无限期|無限期|不限期|不过期|不過期|never|unlimited|lifetime)/i;
const RE_RESET = /重置\D*?(\d+)\s*天/;

/**
 * 从信息文字中读取流量与到期：{used, total, remaining, expire, longTerm, resetDays}，只包含识别到的项。
 * 同一行可以含多项。「剩余流量：10 GB / 100 GB」中的首项是剩余量，不能再按「流量：已用 / 总量」读取。
 */
export function infoFromNames(names) {
  const out = {};
  let up = null, down = null;
  for (const raw of names) {
    const s = String(raw || '');
    let m;
    const remain = RE_REMAIN.exec(s);
    if (remain) {
      if (out.remaining == null) out.remaining = size(remain[1], remain[2]);
      if (out.total == null && remain[3]) out.total = size(remain[3], remain[4]);
    }
    const usage = remain ? s.replace(remain[0], ' ') : s;
    if (out.used == null && (m = RE_USED_TOTAL.exec(usage))) {
      out.used = size(m[1], m[2]);
      if (out.total == null) out.total = size(m[3], m[4]);
    }
    if (up == null && (m = RE_UP.exec(s))) up = size(m[1], m[2]);
    if (down == null && (m = RE_DOWN.exec(s))) down = size(m[1], m[2]);
    if (out.total == null && (m = RE_TOTAL.exec(s))) out.total = size(m[1], m[2]);
    if (RE_EXPIRE_WORD.test(s)) {
      if ((m = RE_DATE.exec(s))) out.expire = Math.floor(new Date(+m[1], m[2] - 1, +m[3], m[4] ? +m[4] : 23, m[5] ? +m[5] : 59).getTime() / 1000);
      else if (RE_LONG.test(s)) out.longTerm = true;
    }
    if (out.resetDays == null && (m = RE_RESET.exec(s))) out.resetDays = +m[1];
  }
  if (out.used == null && (up != null || down != null)) out.used = (up || 0) + (down || 0);
  return out;
}

/** 解析 subscription-userinfo 响应头。 */
function parseUserinfo(s) {
  const o = {};
  String(s || '').split(';').forEach(kv => { const m = /^\s*(\w+)\s*=\s*(\d+)/.exec(kv); if (m) o[m[1].toLowerCase()] = Number(m[2]); });
  return o;
}

/**
 * 合并后的流量与到期：{used, upload, total, remaining, expire, longTerm, guessed, resetDays, manual}，upload 为 used 中的上传部分
 * （只有响应头能区分，其余来源为 0）；什么都不知道时只有推测的长期有效（total 为 0，used、remaining 为 null）。
 * nameInfo 为 infoFromNames 的结果（订阅摘要里保存的那份）；manual = {total: 字节数, expire: 'never' | Unix 秒}，为手动设置的值。
 */
export function trafficFromInfo(userinfo, nameInfo, manual) {
  const h = parseUserinfo(userinfo);
  const n = nameInfo || {};
  const m = manual || {};
  const t = {};
  t.total = m.total || h.total || n.total || 0;
  const headerUsage = h.upload != null || h.download != null;
  t.used = headerUsage ? (h.upload || 0) + (h.download || 0) : n.used ?? null;
  t.upload = h.upload || 0;
  if (t.used == null && n.remaining != null && t.total) t.used = Math.max(0, t.total - n.remaining);
  t.remaining = t.total && t.used != null ? Math.max(0, t.total - t.used) : n.remaining ?? null;
  if (m.expire === 'never') t.longTerm = true;
  else if (m.expire) t.expire = m.expire;
  else if (h.expire) t.expire = h.expire;
  else if (n.expire) t.expire = n.expire;
  else if (n.longTerm) t.longTerm = true;
  else { t.longTerm = true; t.guessed = true; }
  if (n.resetDays != null) t.resetDays = n.resetDays;
  t.manual = { total: !!m.total, expire: !!m.expire };
  return t;
}

/**
 * 多个订阅的流量合计（list 为各订阅的 trafficFromInfo 结果），写成 subscription-userinfo 响应头。
 * 到期取有截止日期的订阅中最晚的一个，都没有截止日期时不写。任何一个订阅的总量或已用量未知时合计没有意义，各项写 0：
 * 有的客户端收不到这个响应头时会一直显示上一次的数字，因此不能省略。
 */
export function totalUserinfo(list) {
  let upload = 0, used = 0, total = 0, expire = 0;
  for (const t of list) {
    if (!t.total || t.used == null) return 'upload=0; download=0; total=0';
    upload += t.upload;
    used += t.used;
    total += t.total;
    expire = Math.max(expire, t.expire || 0);
  }
  return 'upload=' + upload + '; download=' + (used - upload) + '; total=' + total + (expire ? '; expire=' + expire : '');
}
