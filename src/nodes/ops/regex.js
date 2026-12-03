/** Surge 风格的 (?i) 前缀转为 JS 的 i 标志；flags 缺省为不区分大小写。 */
export function compileRegex(src, flags = 'i') {
  let s = String(src);
  if (s.startsWith('(?i)')) { s = s.slice(4); if (!flags.includes('i')) flags += 'i'; }
  return new RegExp(s, flags);
}
