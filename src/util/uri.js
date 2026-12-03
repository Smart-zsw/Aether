/**
 * 代理链接（scheme://userinfo@host:port/path?query#fragment）的解析与拼装。
 * 不依赖运行环境的 URL 类；查询参数中的 + 按字面保留（代理链接中常见于密钥）。
 */

/** 百分号解码；遇到非法序列时保留原文。 */
export function pctDecode(s) {
  if (s == null) return s;
  s = String(s);
  if (!s.includes('%')) return s;
  try { return decodeURIComponent(s); } catch (e) {
    return s.replace(/(%[0-9A-Fa-f]{2})+/g, m => { try { return decodeURIComponent(m); } catch (x) { return m; } });
  }
}

/** 百分号编码（保留 RFC 3986 的非保留字符）。 */
export function pctEncode(s) {
  return encodeURIComponent(String(s)).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

/**
 * 解析代理链接。返回 {scheme, user, pass, userinfo, host, port, path, query, params, fragment}，失败返回 null。
 * params 为 {键（小写）: 值}，同名参数保留最后一个；原始顺序保存在 query 数组中。
 */
export function parseUri(input) {
  const s = String(input || '').trim();
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/(.*)$/s.exec(s);
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  let rest = m[2];
  let fragment = '';
  const hashAt = rest.indexOf('#');
  if (hashAt >= 0) { fragment = pctDecode(rest.slice(hashAt + 1)); rest = rest.slice(0, hashAt); }
  let rawQuery = '';
  const qAt = rest.indexOf('?');
  if (qAt >= 0) { rawQuery = rest.slice(qAt + 1); rest = rest.slice(0, qAt); }
  let path = '';
  const slashAt = rest.indexOf('/');
  if (slashAt >= 0) { path = rest.slice(slashAt); rest = rest.slice(0, slashAt); }
  let userinfo = null;
  const atAt = rest.lastIndexOf('@');
  if (atAt >= 0) { userinfo = rest.slice(0, atAt); rest = rest.slice(atAt + 1); }
  let host = rest, port = null;
  const v6 = /^\[([^\]]+)\](?::(\d+))?$/.exec(rest);
  if (v6) { host = v6[1]; port = v6[2] != null ? Number(v6[2]) : null; }
  else {
    const c = rest.lastIndexOf(':');
    if (c >= 0 && /^\d+$/.test(rest.slice(c + 1))) { host = rest.slice(0, c); port = Number(rest.slice(c + 1)); }
  }
  let user = null, pass = null;
  if (userinfo != null) {
    const c = userinfo.indexOf(':');
    if (c >= 0) { user = pctDecode(userinfo.slice(0, c)); pass = pctDecode(userinfo.slice(c + 1)); }
    else user = pctDecode(userinfo);
  }
  const query = [];
  const params = {};
  for (const part of rawQuery.split('&')) {
    if (!part) continue;
    const e = part.indexOf('=');
    const k = pctDecode(e >= 0 ? part.slice(0, e) : part);
    const v = e >= 0 ? pctDecode(part.slice(e + 1)) : '';
    query.push([k, v]);
    params[k.toLowerCase()] = v;
  }
  return { scheme, user, pass, userinfo, host: pctDecode(host), port, path: pctDecode(path), query, params, fragment };
}

/** 拼装主机与端口（IPv6 加方括号）。 */
export function hostPort(host, port) {
  const h = String(host).includes(':') && !String(host).startsWith('[') ? '[' + host + ']' : String(host);
  return port != null ? h + ':' + port : h;
}

/** 拼装查询字符串；值为 undefined / null / '' 的参数跳过，保持传入顺序。 */
export function buildQuery(pairs) {
  const out = [];
  for (const [k, v] of pairs) {
    if (v === undefined || v === null || v === '') continue;
    out.push(pctEncode(k) + '=' + pctEncode(v));
  }
  return out.length ? '?' + out.join('&') : '';
}
