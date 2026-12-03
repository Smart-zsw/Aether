import { lines } from './text.js';

// ───────────────────────────── YAML 输出 ─────────────────────────────

/** 去掉控制字符（保留 \t 与 \n），其余交给 JSON 写法；JSON 是 YAML 1.2 的子集。 */
export function clean(v) {
  if (typeof v === 'string') return v.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
  if (Array.isArray(v)) return v.map(clean);
  if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[clean(k)] = clean(v[k]); return o; }
  return v;
}
export function j(v) { return JSON.stringify(clean(v)); }

export function emitYaml(doc, meta) {
  const out = [];
  out.push('# 由 Aether ' + meta.version + ' 根据 Surge for Mac 配置自动生成，请勿手动修改。');
  out.push('# 最低 mihomo 内核版本：' + meta.minCore + '');
  for (const [k, v] of doc.head) out.push(k + ': ' + j(v));
  out.push('profile: ' + j(doc.profile));
  out.push('sniffer: ' + j(doc.sniffer));
  out.push('dns: ' + j(doc.dns));
  if (Object.keys(doc.hosts).length) out.push('hosts: ' + j(doc.hosts));
  out.push('proxies:');
  if (!doc.proxies.length) out.push('  []');
  for (const p of doc.proxies) out.push('  - ' + j(p));
  out.push('proxy-groups:');
  if (!doc.groups.length) out.push('  []');
  for (const g of doc.groups) out.push('  - ' + j(g));
  const pk = Object.keys(doc.providers);
  if (pk.length) {
    out.push('rule-providers:');
    for (const k of pk) {
      const p = doc.providers[k];
      out.push('  ' + j(k) + ':');
      out.push('    type: inline');
      out.push('    behavior: ' + p.behavior);
      out.push('    payload:');
      for (const x of p.payload) out.push('      - ' + j(x));
    }
  }
  out.push('rules:');
  for (const r of doc.rules) out.push('  - ' + j(r));
  out.push('');
  return out.join('\n');
}

/** 回读检查：逐行确认值是合法 JSON（inline、domain 等关键字除外），返回不合法的行号。 */
export function checkYaml(text) {
  const errs = [];
  lines(text).forEach((ln, i) => {
    if (!ln || ln[0] === '#') return;
    let m = /^\s*- (.+)$/.exec(ln) || /^[^\s"][^:]*: (.+)$/.exec(ln) || /^\s+(?:"[^"]*"|[a-z-]+): (.+)$/.exec(ln);
    if (!m) return;
    const v = m[1];
    if (/^(inline|domain|classical|ipcidr)$/.test(v)) return;
    try { JSON.parse(v); } catch (e) { errs.push(i + 1); }
  });
  return errs;
}
