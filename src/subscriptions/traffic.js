/**
 * 流量与到期。来源按优先级：手动设置 → 下载响应头 subscription-userinfo → 信息条目的名称
 * （如「剩余流量：188.15 GB」「Traffic: 100 GB | 1000 GB」「套餐到期：2026-12-30」「套餐到期：长期有效」）。
 * 都没有到期信息时视为长期有效，并标记为推测，用户可在订阅设置中修改。
 */

const UNIT = { K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4, P: 1024 ** 5 };
const NUM = '(\\d+(?:\\.\\d+)?)\\s*([KMGTP])i?B?';
const size = (n, u) => Math.round(parseFloat(n) * UNIT[u.toUpperCase()]);

const RE_USED_TOTAL = new RegExp('(?:traffic|流量|已用|used)\\D*?' + NUM + '\\s*[|/／]\\s*' + NUM, 'i');
const RE_REMAIN = new RegExp('(?:剩余|剩餘|remain\\w*)\\D*?(?:\\d+(?:\\.\\d+)?\\s*%\\s*)?' + NUM, 'i');
const RE_TOTAL = new RegExp('(?:总流量|總流量|套餐流量|total)\\D*?' + NUM, 'i');
const RE_EXPIRE_WORD = /(到期|过期|過期|有效期|expire)/i;
const RE_DATE = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?:\D+(\d{1,2}):(\d{2}))?/;
const RE_LONG = /(长期|長期|永久|无限期|無限期|不限期|不过期|不過期|never|unlimited|lifetime)/i;
const RE_RESET = /重置\D*?(\d+)\s*天/;

/** 从节点名称中读取流量与到期：{used, total, remaining, expire, longTerm, resetDays}，只包含识别到的项。 */
export function infoFromNames(names) {
  const out = {};
  for (const raw of names) {
    const s = String(raw || '');
    let m;
    if (out.total == null && (m = RE_USED_TOTAL.exec(s))) { out.used = size(m[1], m[2]); out.total = size(m[3], m[4]); continue; }
    if (out.remaining == null && (m = RE_REMAIN.exec(s)) && !RE_RESET.test(s)) out.remaining = size(m[1], m[2]);
    if (out.total == null && (m = RE_TOTAL.exec(s))) out.total = size(m[1], m[2]);
    if (RE_EXPIRE_WORD.test(s)) {
      if ((m = RE_DATE.exec(s))) out.expire = Math.floor(new Date(+m[1], m[2] - 1, +m[3], m[4] ? +m[4] : 23, m[5] ? +m[5] : 59).getTime() / 1000);
      else if (RE_LONG.test(s)) out.longTerm = true;
    }
    if (out.resetDays == null && (m = RE_RESET.exec(s))) out.resetDays = +m[1];
  }
  return out;
}

/** 解析 subscription-userinfo 响应头。 */
export function parseUserinfo(s) {
  const o = {};
  String(s || '').split(';').forEach(kv => { const m = /^\s*(\w+)\s*=\s*(\d+)/.exec(kv); if (m) o[m[1]] = Number(m[2]); });
  return o;
}

/**
 * 合并后的流量与到期：{used, total, remaining, expire, longTerm, guessed, resetDays, manual}；
 * 什么都不知道时只有推测的长期有效（total 为 0，used、remaining 为 null）。
 * manual = {total: 字节数, expire: 'never' | Unix 秒}，为手动设置的值。
 */
export function trafficOf(userinfo, names, manual) {
  return trafficFromInfo(userinfo, infoFromNames(names || []), manual);
}

/** 同 trafficOf，nameInfo 为预先算好的 infoFromNames 结果（订阅摘要里保存的那份）。 */
export function trafficFromInfo(userinfo, nameInfo, manual) {
  const h = parseUserinfo(userinfo);
  const n = nameInfo || {};
  const m = manual || {};
  const t = {};
  t.total = m.total || h.total || n.total || 0;
  t.used = h.total || h.upload || h.download ? (h.upload || 0) + (h.download || 0) : n.used != null ? n.used : n.remaining != null && t.total ? Math.max(0, t.total - n.remaining) : null;
  t.remaining = n.remaining != null ? n.remaining : t.total && t.used != null ? Math.max(0, t.total - t.used) : null;
  if (m.expire === 'never') t.longTerm = true;
  else if (m.expire) t.expire = m.expire;
  else if (h.expire) t.expire = h.expire;
  else if (n.expire) t.expire = n.expire;
  else if (n.longTerm) t.longTerm = true;
  else { t.longTerm = true; t.guessed = true; }
  if (n.resetDays != null) t.resetDays = n.resetDays;
  t.manual = { total: !!m.total, expire: !!m.expire };
  if (!t.total && t.used == null && t.remaining == null && t.guessed) return { longTerm: true, guessed: true, manual: t.manual, total: 0, used: null, remaining: null };
  return t;
}
