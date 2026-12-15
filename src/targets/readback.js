/**
 * 发布前的回读检查工具：把生成的配置按客户端写法逐行读回，检查格式、名称引用、规则类型与资源地址。
 * 各客户端模块的 check 由这些工具组成；Clash 与 Stash 的检查见 clash-format.js。
 */
import { LAN_RULESET, builtinName, getParam, parseGroupLine, parseProxyLine, parseRule } from '../surge/parse.js';
import { CONTROL_CHAR, isComment, lines, listFew } from '../util/text.js';
import { decodeBase64 } from '../util/base64.js';
import { AETHER, AETHER_END, isRulesetRule, parseRulesetId } from './common.js';
import { RULESET_PATH, convertRuleset, parseQuantumultXRule, rulesetRowError } from './rules.js';

export const UNREADABLE = '有无法读回的行';
export const lineNo = n => '第 ' + n + ' 行';

/** 问题汇总：同类问题合并为一条，列出前 3 个例子与总数。list() 返回问题说明的数组。 */
export function issues() {
  const m = new Map();
  return {
    add(kind, example) {
      if (!m.has(kind)) m.set(kind, []);
      const l = m.get(kind);
      if (!l.includes(example)) l.push(example);
    },
    list: () => Array.from(m, ([kind, ex]) => kind + '：' + listFew(ex, ' 等 ' + ex.length + ' 处')),
  };
}

/** CONTROL_CHAR 中除换行以外的字符：整段文本先判断一次，含有时才逐行定位。 */
const CONTROL_IN_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f]/;

/** 含有控制字符（见 CONTROL_CHAR，包括 CR）的行写进问题；where 为问题前缀（如「节点资源」）。 */
export function controlChars(text, bad, where = '') {
  const t = String(text || '');
  if (!CONTROL_IN_TEXT.test(t)) return;
  t.split('\n').forEach((ln, i) => { if (CONTROL_CHAR.test(ln)) bad.add(where + '含有控制字符', lineNo(i + 1)); });
}

/**
 * 控制字符检查（见 controlChars），用作 splitCheck 的逐行检查：正文，以及 extra 中的附属文件
 * （where(附属文件 id) 为问题前缀；未提供时不检查附属文件）。返回问题列表。
 */
export function controlCheck(out, where) {
  const bad = issues();
  controlChars(out.text, bad);
  if (where) for (const [id, t] of Object.entries(out.extra || {})) controlChars(t, bad, where(id));
  return bad.list();
}

/**
 * 分成两部分的发布前检查：lines(生成结果) 为与上下文无关的逐行检查（如控制字符、单行格式），each(生成结果) 为跨行检查
 * （名称引用、计数、必需的规则等）。返回完整的检查 check(生成结果)，并带上这两部分：发布前逐个版本区间检查时，
 * 逐行检查对整份原文只做一次（见 check.js 的 selfCheck）。
 */
export const splitCheck = (lines, each) => Object.assign(out => lines(out).concat(each(out)), { lines, each });

/** 逐行读取配置：each(段名, 行, 行号)。段名为所在 [段] 的名称，不在任何段中的行为空；跳过段标题、空行与注释。 */
export function eachLine(text, each) {
  let sec = '';
  lines(text).forEach((ln, i) => {
    const m = /^\s*\[([^\]]+)\]\s*$/.exec(ln);
    if (m) { sec = m[1].trim(); return; }
    if (!isComment(ln)) each(sec, ln, i + 1);
  });
}

/** 配置中的段名集合。 */
export function sectionNames(text) {
  return new Set(Array.from(String(text || '').matchAll(/^\s*\[([^\]]+)\]\s*$/mg), m => m[1].trim()));
}

/**
 * 名称表：define 登记节点、策略组等可引用的名称（重名写进问题），ref 记下引用；report 把引用了未定义名称的写进问题。
 * builtins 为客户端的内置策略名（不区分大小写），other(名称) 判断其他可用的写法（如 Surge 的 DEVICE:）。
 */
export function nameTable(builtins, other = () => false) {
  const defined = new Set(), dup = new Set(), refs = new Set();
  const bi = new Set(Array.from(builtins, x => String(x).toLowerCase()));
  return {
    define(n) { if (defined.has(n)) dup.add(n); defined.add(n); },
    ref(n) { refs.add(n); },
    report(bad) {
      for (const n of dup) bad.add('有重复的名称', '「' + n + '」');
      for (const n of refs) if (!defined.has(n) && !bi.has(String(n).toLowerCase()) && !other(n)) bad.add('引用了未定义的名称', '「' + n + '」');
    },
  };
}

/** 远程地址：http(s) 网址，主机名不为空且不含空白。 */
export const isRemoteUrl = u => /^https?:\/\/[^\s/]+\S*$/i.test(u);


/**
 * 规则集与远程规则的地址：http(s) 网址，或 Aether 规则集地址；后者的格式须为本客户端的格式之一（fmts），
 * 标识须登记在发布内容 rs 中（否则应答 404）；Quantumult X 格式除规则段（每行自带策略）外须带策略。
 * 返回 {fmt, rows, policy}，地址无效时为 null。rows 为由 Aether 提供、内容已在发布内容中的规则行（规则段、内联规则集与 LAN），
 * 远程规则集与 http(s) 地址为 null（内容在应答时才从缓存读取）。
 */
export function resolveRuleset(url, fmts, rs) {
  if (isRemoteUrl(url)) return { fmt: null, rows: null, policy: null };
  const m = url.startsWith(AETHER) && url.endsWith(AETHER_END) ? RULESET_PATH.exec(url.slice(AETHER.length, -AETHER_END.length)) : null;
  if (!m || !fmts.includes(m[1]) || !rs || !rs.allow.includes(m[2])) return null;
  const [, fmt, id, pol64] = m;
  const policy = pol64 ? decodeBase64(pol64) : null;
  const ref = parseRulesetId(id);
  if (!ref) return null;
  if (ref.kind === 'segment') return rs.segs[id] == null ? null : { fmt, rows: lines(rs.segs[id]).filter(l => l.trim()), policy };
  if (fmt === 'quantumult-x' && !policy) return null;
  const text = ref.kind === 'lan' ? LAN_RULESET : ref.kind === 'inline' ? rs.inline[id] : undefined;
  if (ref.kind === 'inline' && text == null) return null;
  if (text == null) return { fmt, rows: null, policy };
  return { fmt, rows: convertRuleset(fmt, { text, domainSet: false }, { policy: policy || '' }).lines, policy };
}

/**
 * 检查规则集地址并逐行校验其中由 Aether 提供的规则（见 resolveRuleset）。onRow(行) 用于额外检查（如 Quantumult X 每行的策略）。
 */
export function checkRuleset(url, fmts, rs, bad, no, onRow) {
  const r = resolveRuleset(url, fmts, rs);
  if (!r) { bad.add('有无效的规则集地址', lineNo(no)); return; }
  for (const row of r.rows || []) {
    if (rulesetRowError(r.fmt, row)) { bad.add('引用的规则集中有无法读回的行', lineNo(no)); return; }
    if (onRow) onRow(row);
  }
}

/** Quantumult X 规则行中的策略（供 checkRuleset 的 onRow 登记引用）。 */
export const quantumultXRowPolicy = row => { const r = parseQuantumultXRule(row); return r && r.policy; };

/** [Proxy] 一行能否读回：有名称与类型，带地址的类型须有服务器与有效端口。返回 parseProxyLine 的结果或 null。 */
function readProxy(ln) {
  const p = parseProxyLine(ln);
  if (!p || !p.name || !/^[a-z0-9-]+$/.test(p.type)) return null;
  if (p.server === null) return p;
  return p.server && Number.isInteger(p.port) && p.port > 0 && p.port < 65536 ? p : null;
}

/** subnet / ssid 组中引用策略的参数。 */
const GROUP_POLICY_PARAMS = new Set(['default', 'underlying-proxy']);
const isSubnetType = t => t === 'subnet' || t === 'ssid';

/**
 * Surge 写法配置（Surge、Shadowrocket、Surfboard）的回读检查，返回 check(生成结果)（逐行检查为 controlCheck，见 splitCheck）。spec：
 *   builtins、policyOk(名称)：内置策略名与其他可用的策略写法（见 nameTable）；upstream：节点前置代理的参数名；
 *   groupTypes：可用的策略组类型；ruleOk(规则)：规则类型与写法是否受支持（null 表示不检查）；
 *   rulesetFmts：可引用的 Aether 规则集格式；localSets：可以引用 LAN、SYSTEM 与 [Ruleset 名称] 段中的内联规则集。
 * [Proxy]、[Proxy Group]、[Rule] 的每一行都须能读回；策略组成员、前置代理、subnet / ssid 组的默认策略与条件策略、规则的策略须已定义；
 * subnet / ssid 以外的策略组须有成员；WireGuard 节点引用的 [WireGuard 段名] 须存在；节点数、策略组数与生成时一致；有 FINAL。
 */
export const checkSurgeFormat = spec => splitCheck(controlCheck, out => surgeFormatRefs(out, spec));

/** checkSurgeFormat 的跨行检查。 */
function surgeFormatRefs(out, spec) {
  const bad = issues();
  const names = nameTable(spec.builtins, spec.policyOk);
  const sections = sectionNames(out.text);
  let nodes = 0, groups = 0, final = false;
  const rulesetValue = (v, no) => {
    if (spec.localSets && (v === 'LAN' || v === 'SYSTEM' || sections.has('Ruleset ' + v))) return;
    checkRuleset(v, spec.rulesetFmts, out.rs, bad, no);
  };
  const walkSets = (r, no) => { if (isRulesetRule(r)) rulesetValue(r.value, no); (r.subs || []).forEach(s => walkSets(s, no)); };
  eachLine(out.text, (sec, ln, no) => {
    if (sec === 'Proxy') {
      const p = readProxy(ln);
      if (!p) { bad.add(UNREADABLE, lineNo(no)); return; }
      nodes++;
      names.define(p.name);
      const up = getParam(p, spec.upstream);
      if (up) names.ref(up);
      const wg = p.type === 'wireguard' && getParam(p, 'section-name');
      if (wg && !sections.has('WireGuard ' + wg)) bad.add('缺少 WireGuard 段', '「' + wg + '」');
    } else if (sec === 'Proxy Group') {
      const g = parseGroupLine(ln);
      if (!g || !g.name || !spec.groupTypes.has(g.type)) { bad.add(UNREADABLE, lineNo(no)); return; }
      groups++;
      names.define(g.name);
      g.members.forEach(names.ref);
      for (const [k, v] of g.params) if (GROUP_POLICY_PARAMS.has(k)) names.ref(v);
      g.subnet.forEach(([, v]) => names.ref(v));
      if (!isSubnetType(g.type) && !g.members.length) bad.add('有没有成员的策略组', '「' + g.name + '」');
    } else if (sec === 'Rule') {
      const r = parseRule(ln, true);
      if (!r || !r.policy || (r.type !== 'FINAL' && !r.value && !r.subs)) { bad.add(UNREADABLE, lineNo(no)); return; }
      names.ref(r.policy);
      if (r.type === 'FINAL') { final = true; return; }
      if (!isRulesetRule(r) && spec.ruleOk && !spec.ruleOk(r)) bad.add('使用了不支持的规则', lineNo(no) + '（' + r.type + '）');
      walkSets(r, no);
    }
  });
  names.report(bad);
  const reasons = bad.list();
  if (nodes !== out.nodeCount) reasons.push('回读校验失败：节点数不一致');
  if (groups !== out.groupCount) reasons.push('回读校验失败：策略组数不一致');
  if (!final) reasons.push('缺少 FINAL 规则');
  return reasons;
}

/** Surge 的策略写法：内置策略（不区分大小写）与 Ponte 设备策略 DEVICE:名称。 */
export const surgePolicyOk = n => !!builtinName(n) || /^DEVICE:./i.test(n);
