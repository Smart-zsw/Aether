/** application/x-www-form-urlencoded 解析；同名字段（如多选框）合并为数组。 */
export function parseForm(body) {
  const o = {};
  const dec = s => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { return s; } };
  String(body || '').split('&').forEach(kv => {
    if (!kv) return;
    const i = kv.indexOf('=');
    const k = dec(i < 0 ? kv : kv.slice(0, i));
    const v = i < 0 ? '' : dec(kv.slice(i + 1));
    if (k in o) o[k] = [].concat(o[k], v); else o[k] = v;
  });
  return o;
}
