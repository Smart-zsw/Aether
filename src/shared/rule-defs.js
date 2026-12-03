/**
 * 处理规则在管理页中的定义：名称、表单字段、表单 ⇄ 参数的转换与摘要。
 * 字段类型：text（单行）、lines（多行，每行一项）、select（单选）、checks（多选）、code（脚本）。
 */
import { REGIONS } from '../nodes/ops/regions.js';
import { NODE_TYPES } from '../nodes/types.js';
import { compileRegex } from '../nodes/ops/regex.js';
import { dedupeFormat } from '../nodes/ops/dedupe-format.js';
import { DEFAULT_INFO_KEYWORDS } from '../nodes/ops/info-keywords.js';

const ON_OFF = [['on', '一并移除'], ['off', '保留']];
const MODE = { key: 'mode', label: '方式', kind: 'select', options: [['keep', '保留匹配的节点'], ['drop', '排除匹配的节点']] };
const REGION_OPTIONS = REGIONS.map(([code, flag, label]) => [code, flag + ' ' + label]);
const TYPE_OPTIONS = NODE_TYPES.map(t => [t, t]);
const list = v => String(v || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
const checked = v => (Array.isArray(v) ? v : v ? [v] : []);
const nonEmpty = (arr, msg) => { if (!arr.length) throw new Error(msg); return arr; };
const validRegex = arr => { for (const p of arr) compileRegex(p); return arr; };

export const RULE_DEFS = {
  'filter.useless': {
    label: '筛选信息条目', group: '筛选',
    hint: '去掉机场混在节点里的提示条目：剩余流量、到期时间、官网、请更新订阅等。条目中的流量与到期信息仍会被读取，用于订阅的流量显示。',
    fields: [
      { key: 'keywords', label: '关键词（名称包含任一关键词即视为信息条目，不区分大小写）', kind: 'lines' },
      { key: 'website', label: '名称本身是网址的条目（如「INFI.pw」）', kind: 'select', options: ON_OFF },
      { key: 'sameServer', label: '与信息条目指向同一服务器、且识别不出地区的条目', kind: 'select', options: ON_OFF },
      { key: 'badServer', label: '服务器地址无效的条目（如 127.0.0.1）', kind: 'select', options: ON_OFF },
    ],
    toArgs: f => ({ keywords: list(f.keywords), website: f.website !== 'off', sameServer: f.sameServer !== 'off', badServer: f.badServer !== 'off' }),
    toForm: a => ({
      keywords: [].concat(a.keywords || DEFAULT_INFO_KEYWORDS).join('\n'),
      website: a.website === false ? 'off' : 'on', sameServer: a.sameServer === false ? 'off' : 'on', badServer: a.badServer === false ? 'off' : 'on',
    }),
    summary: a => [].concat(a.keywords || DEFAULT_INFO_KEYWORDS).length + ' 个关键词' + (a.website === false ? '' : '，网址') + (a.sameServer === false ? '' : '，同服务器的提示') + (a.badServer === false ? '' : '，无效地址'),
  },
  'filter.regex': {
    label: '正则筛选', group: '筛选',
    fields: [{ key: 'patterns', label: '正则表达式（任一命中即视为匹配）', kind: 'lines' }, MODE],
    toArgs: f => ({ patterns: validRegex(list(f.patterns)), mode: f.mode === 'drop' ? 'drop' : 'keep' }),
    summary: a => (a.mode === 'drop' ? '排除 ' : '保留 ') + (a.patterns || []).join(' | '),
  },
  'filter.region': {
    label: '地区筛选', group: '筛选',
    fields: [{ key: 'regions', label: '地区', kind: 'checks', options: REGION_OPTIONS }, MODE],
    toArgs: f => ({ regions: checked(f.regions), mode: f.mode === 'drop' ? 'drop' : 'keep' }),
    summary: a => (a.mode === 'drop' ? '排除 ' : '保留 ') + (a.regions || []).join('、'),
  },
  'filter.type': {
    label: '协议筛选', group: '筛选',
    fields: [{ key: 'types', label: '协议', kind: 'checks', options: TYPE_OPTIONS }, MODE],
    toArgs: f => ({ types: checked(f.types), mode: f.mode === 'drop' ? 'drop' : 'keep' }),
    summary: a => (a.mode === 'drop' ? '排除 ' : '保留 ') + (a.types || []).join('、'),
  },
  'filter.condition': {
    label: '条件筛选', group: '筛选',
    fields: [
      { key: 'conditions', label: '条件（每行一条：字段 运算 值；字段如 name、type、server、port、region；运算为 eq、ne、contains、regex、in、exists）', kind: 'lines' },
      { key: 'match', label: '组合', kind: 'select', options: [['all', '全部满足'], ['any', '任一满足']] }, MODE,
    ],
    toArgs: f => ({
      conditions: nonEmpty(list(f.conditions), '至少填写一个条件').map(l => { const m = /^(\S+)\s+(eq|ne|contains|regex|in|exists)(?:\s+(.*))?$/.exec(l); if (!m) throw new Error('条件格式错误：' + l); return { field: m[1], op: m[2], value: m[3] || '' }; }),
      match: f.match === 'any' ? 'any' : 'all', mode: f.mode === 'drop' ? 'drop' : 'keep',
    }),
    toForm: a => ({ conditions: (a.conditions || []).map(c => [c.field, c.op, c.value].filter(Boolean).join(' ')).join('\n'), match: a.match, mode: a.mode }),
    summary: a => (a.mode === 'drop' ? '排除 ' : '保留 ') + (a.conditions || []).map(c => c.field + ' ' + c.op + ' ' + (c.value || '')).join(a.match === 'any' ? ' 或 ' : ' 且 '),
  },
  'rename.regex': {
    label: '正则重命名', group: '重命名',
    fields: [{ key: 'rules', label: '替换（查找为正则，替换内容可用 $1 引用分组）', kind: 'lines' }],
    toArgs: f => ({ rules: list(f.rules).map(l => { const i = l.indexOf('=>'); const r = { pattern: (i < 0 ? l : l.slice(0, i)).trim(), replace: i < 0 ? '' : l.slice(i + 2).trim() }; compileRegex(r.pattern); return r; }) }),
    toForm: a => ({ rules: (a.rules || []).map(r => r.pattern + ' => ' + r.replace).join('\n') }),
    summary: a => (a.rules || []).map(r => r.pattern + ' → ' + (r.replace || '（删除）')).join('；'),
  },
  'rename.delete': {
    label: '删除名称中的内容', group: '重命名',
    fields: [{ key: 'patterns', label: '要删除的内容（正则）', kind: 'lines' }],
    toArgs: f => ({ patterns: validRegex(list(f.patterns)) }),
    summary: a => (a.patterns || []).join(' | '),
  },
  'rename.flag': {
    label: '旗帜', group: '重命名',
    fields: [
      { key: 'mode', label: '方式', kind: 'select', options: [['add', '按地区添加旗帜'], ['remove', '移除旗帜']] },
      { key: 'twFlag', label: '台湾节点使用的旗帜', kind: 'select', options: [['🇨🇳', '🇨🇳 中国国旗'], ['🇹🇼', '🇹🇼（地区设为中国大陆的苹果设备上显示为空白方框）']] },
    ],
    toArgs: f => ({ mode: f.mode === 'remove' ? 'remove' : 'add', twFlag: f.twFlag === '🇹🇼' ? '🇹🇼' : '🇨🇳' }),
    summary: a => (a.mode === 'remove' ? '移除旗帜' : '添加旗帜'),
  },
  'rename.source': {
    label: '添加机场标识', group: '重命名', scope: 'global',
    hint: '在名称中加上节点所属机场的标识，区分多个机场的节点。标识在各订阅的设置中修改（默认为订阅名称，可设为不加）。',
    fields: [{ key: 'template', label: '格式：{tag} 为机场标识，{name} 为节点名称。例如「{tag} | {name}」「[{tag}] {name}」「{name} - {tag}」', kind: 'text' }],
    toArgs: f => {
      const template = String(f.template || '').trim() || '{tag} | {name}';
      if (!/\{tag\}/.test(template) || !/\{name\}/.test(template)) throw new Error('格式中需要同时包含 {tag} 与 {name}');
      return { template };
    },
    summary: a => '格式：' + String(a.template || '{tag} | {name}').replace('{tag}', '机场标识').replace('{name}', '节点名称'),
  },
  'rename.template': {
    label: '模板重命名', group: '重命名',
    fields: [{ key: 'template', label: '模板，可用 {name} {flag} {region} {code} {type} {tag} {index} {index2}（{tag} 为机场标识）', kind: 'text' }],
    toArgs: f => ({ template: String(f.template || '{name}') }),
    summary: a => a.template,
  },
  'sort.name': {
    label: '按名称排序', group: '排序',
    fields: [{ key: 'order', label: '顺序', kind: 'select', options: [['asc', '升序'], ['desc', '降序']] }],
    toArgs: f => ({ order: f.order === 'desc' ? 'desc' : 'asc' }),
    summary: a => (a.order === 'desc' ? '降序' : '升序'),
  },
  'sort.region': {
    label: '按地区排序', group: '排序',
    fields: [{ key: 'regions', label: '地区顺序（地区代码，按优先级用逗号分隔，例如 HK, TW, JP, SG, US）', kind: 'text' }],
    toArgs: f => ({ regions: String(f.regions || '').split(/[,，\s]+/).map(s => s.trim().toUpperCase()).filter(Boolean) }),
    toForm: a => ({ regions: (a.regions || []).join(', ') }),
    summary: a => (a.regions || []).join(' > '),
  },
  'sort.regex': {
    label: '按正则排序', group: '排序',
    fields: [{ key: 'patterns', label: '正则（先命中的排在前面）', kind: 'lines' }],
    toArgs: f => ({ patterns: validRegex(list(f.patterns)) }),
    summary: a => (a.patterns || []).join(' > '),
  },
  'dedupe': {
    label: '重名处理', group: '其他',
    fields: [
      { key: 'by', label: '判定依据', kind: 'select', options: [['name', '名称相同'], ['server', '服务器、端口与认证相同']] },
      { key: 'action', label: '处理方式', kind: 'select', options: [['rename', '追加序号'], ['drop', '只保留第一个']] },
      { key: 'format', label: '序号格式（{n} 为序号）', kind: 'text' },
    ],
    toArgs: f => ({ by: f.by === 'server' ? 'server' : 'name', action: f.action === 'drop' ? 'drop' : 'rename', format: dedupeFormat(f.format) }),
    summary: a => (a.by === 'server' ? '按服务器' : '按名称') + '，' + (a.action === 'drop' ? '只保留第一个' : '追加序号'),
  },
  'set.quick': {
    label: '快捷设置', group: '其他',
    fields: ['udp', 'tfo', 'skip-cert-verify'].map(k => ({ key: k, label: { udp: 'UDP 转发', tfo: 'TCP Fast Open', 'skip-cert-verify': '跳过证书验证' }[k], kind: 'select', options: [['keep', '保持原样'], ['on', '开启'], ['off', '关闭']] })),
    toArgs: f => ({ udp: f.udp || 'keep', tfo: f.tfo || 'keep', 'skip-cert-verify': f['skip-cert-verify'] || 'keep' }),
    summary: a => ['udp', 'tfo', 'skip-cert-verify'].filter(k => a[k] && a[k] !== 'keep').map(k => k + '=' + a[k]).join('，') || '无更改',
  },
  'script': {
    label: '脚本', group: '其他',
    hint: '以 (nodes, ctx) 为参数执行，须返回节点数组；节点字段与 mihomo 配置一致。ctx 提供 detectRegion、regionByCode、removeFlags 与 target。',
    fields: [{ key: 'code', label: '脚本', kind: 'code' }],
    toArgs: f => { const code = String(f.code || ''); new Function('nodes', 'ctx', code); return { code }; },
    summary: a => String(a.code || '').split('\n')[0].slice(0, 60),
  },
};

export const RULE_GROUPS = ['筛选', '重命名', '排序', '其他'];

/** 规则参数 → 表单初值。 */
export function argsToForm(type, args) {
  const d = RULE_DEFS[type];
  if (!d) return {};
  if (d.toForm) return d.toForm(args || {});
  const f = {};
  for (const fd of d.fields) {
    const v = (args || {})[fd.key];
    f[fd.key] = fd.kind === 'lines' && Array.isArray(v) ? v.join('\n') : v;
  }
  return f;
}

/** 表单 → 规则；参数无效时抛出带说明的 Error。 */
export function formToRule(type, form) {
  const d = RULE_DEFS[type];
  if (!d) throw new Error('未知的规则类型');
  try { return { type, args: d.toArgs(form) }; }
  catch (e) { throw new Error(d.label + '：' + (e.message || e)); }
}

/** 规则类型的显示名称；未知类型显示类型本身。 */
export const ruleLabel = type => (RULE_DEFS[type] ? RULE_DEFS[type].label : type || '');

/** 规则的一行摘要；参数不完整导致摘要函数出错时为空。 */
export function ruleSummary(op) {
  const d = op && RULE_DEFS[op.type];
  try { return d && d.summary ? d.summary(op.args || {}) : ''; } catch (e) { return ''; }
}
