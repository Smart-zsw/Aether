/**
 * 地区识别：从节点名称识别国家或地区，用于地区筛选、旗帜添加与按地区排序。
 *
 * 地区全集与名称来自运行环境的 Intl.DisplayNames：遍历两字母代码 AA–ZZ，取简体、繁体与英文名称（首次使用时生成并缓存），
 * 去掉 NOT_REGIONS 中的代码。旗帜由代码算出（两个区域指示符号）。各运行环境的 ICU 数据写法不尽相同（如 CN 在 Apple 平台上为
 * 「中国大陆」「China mainland」，在 Node 中为「中国」「China」），手工表补充常用写法与跨平台别名。
 * 运行环境不提供 Intl.DisplayNames 时退回手工表（关键词、代码写法与本地区旗帜）识别：日本、新加坡等常用地区的名称只来自 Intl，
 * 这时识别不出，显示名称没有手工覆盖的用代码代替。
 *
 * MANUAL 按识别优先级排列，每项为 [地区代码, 关键词, 额外代码, 显示覆盖]。
 * 关键词中的字符串和 Intl 名称一起扫描，特殊写法用正则。地区代码与额外代码按字母边界匹配，避免 US 误中 RUS；
 * 小写只在紧跟编号时识别（如 hk01、jp-2），普通单词和倍率不算。显示覆盖可指定 label 和 flag，
 * 如台湾显示 🇨🇳，识别仍按原始地区代码。
 *
 * 匹配顺序：
 *   1. 手工表中的地区，按优先级：本地区的旗帜、关键词、代码写法或 Intl 名称任一命中即是；
 *   2. 其余地区的旗帜；
 *   3. 其余地区的 Intl 名称，取在名称中最靠前的。
 * 名称（Intl 名称与不含正则的关键词）合成一个按长度从长到短排列的正则，从左到右扫描、互不重叠，
 * 因此「赤道几内亚」「南苏丹」「印度尼西亚」「North Korea」不会命中其中较短的「几内亚」「苏丹」「印度」「Korea」。
 * 名称不区分大小写。中文名称与手工表中地区的英文名称按子串匹配（JapanIEPL、TaiwanHinet 之类的连写也能识别）；
 * 其余地区的英文名称按单词边界匹配（Niger 不命中 Nigeria，Oman 不命中 Romania）。
 */

const MANUAL = [
  ['HK', ['香港', /港(?![区區口])/i, /Hong ?Kong/i, 'HKG'], [], { label: '香港' }],
  ['TW', ['台北', '新北', '高雄', '彰化', 'Taipei'], ['TWN'], { flag: '🇨🇳' }],
  ['MO', ['澳门', '澳門', 'Macao', 'Macau'], [], { label: '澳门' }],
  ['JP', ['东京', '東京', '大阪', '埼玉', 'Tokyo', 'Osaka'], ['JPN']],
  ['KR', ['韓國', '首尔', '首爾', '春川', 'Korea', 'Seoul'], ['KOR']],
  ['SG', ['狮城', '獅城'], ['SGP']],
  ['US', ['马里兰', '洛杉矶', '洛杉磯', '圣何塞', '聖何塞', '硅谷', '西雅图', '纽约', '紐約', '芝加哥', '达拉斯', '凤凰城', '波特兰', '迈阿密', '亚特兰大', '新泽西',
    'America', 'Los Angeles', 'San Jose', 'Silicon Valley', 'Seattle', 'New York', 'New Jersey', 'Chicago', 'Dallas', 'Phoenix', 'Ashburn'], ['USA']],
  ['CA', ['多伦多', '温哥华', '蒙特利尔', 'Toronto', 'Vancouver', 'Montreal'], ['CAN']],
  ['GB', ['伦敦', '倫敦', 'Britain', 'England', 'London'], ['UK', 'GBR']],
  ['DE', ['法兰克福', '法蘭克福', 'Frankfurt'], ['DEU']],
  ['FR', ['巴黎', 'Paris'], ['FRA']],
  ['NL', ['阿姆斯特丹', 'Amsterdam'], ['NLD']],
  ['IT', ['米兰', 'Milan'], ['ITA']],
  ['ES', ['马德里', 'Madrid'], ['ESP']],
  ['CH', ['苏黎世', 'Zurich'], ['CHE']],
  ['SE', ['斯德哥尔摩', 'Stockholm'], ['SWE']],
  ['NO', [], ['NOR']],
  ['FI', ['Helsinki'], ['FIN']],
  ['DK', [], ['DNK']],
  ['IE', ['Dublin'], ['IRL']],
  ['PL', ['Warsaw'], ['POL']],
  ['AT', ['Vienna'], ['AUT']],
  ['BE', [], ['BEL']],
  ['PT', [], ['PRT']],
  ['CZ', ['Czech'], ['CZE']],
  ['HU', [], ['HUN']],
  ['RO', [], ['ROU']],
  ['UA', [], ['UKR']],
  ['MD', [], ['MDA']],
  ['RU', ['莫斯科', 'Moscow'], ['RUS']],
  ['TR', ['伊斯坦布尔', 'Turkey', 'Istanbul'], ['TUR']],
  ['IL', [], ['ISR']],
  ['AE', ['阿联酋', '阿聯酋', '迪拜', 'Dubai'], ['UAE', 'ARE'], { label: '阿联酋' }],
  ['IN', ['孟买', 'Mumbai'], ['IND']],
  ['TH', ['曼谷', 'Bangkok'], ['THA']],
  ['VN', ['胡志明', 'Viet Nam'], ['VNM']],
  ['MY', ['吉隆坡', 'Kuala Lumpur'], ['MYS']],
  ['ID', ['雅加达', 'Jakarta'], ['IDN']],
  ['PH', ['马尼拉', 'Manila'], ['PHL']],
  ['AU', ['悉尼', '墨尔本', 'Sydney', 'Melbourne'], ['AUS']],
  ['NZ', [], ['NZL']],
  ['BR', ['圣保罗', 'Sao Paulo', 'São Paulo'], ['BRA']],
  ['AR', [], ['ARG']],
  ['MX', [], ['MEX']],
  ['CL', [], ['CHL']],
  ['ZA', [], ['ZAF']],
  ['EG', [], ['EGY']],
  ['NG', [], ['NGA']],
  ['KZ', [], ['KAZ']],
  ['PK', [], ['PAK']],
  ['BD', [], ['BGD'], { label: '孟加拉' }],
  ['KH', [], ['KHM']],
  ['MN', [], ['MNG']],
  ['CN', ['中国', '中國', 'China', '回国', '回國', '大陆', '大陸', '上海', '北京', '广州', '深圳', '杭州', '江苏', '浙江'], ['CHN'], { label: '中国' }],
];

/**
 * Intl 有名称、但不作为地区的代码：区域组织与集合（EU、EZ、UN、QO）、伪地区与未知地区（XA、XB、ZZ），
 * 以及已废弃、名称与现行代码相同的旧代码（如 UK 同 GB、SU 同 RU、DD 同 DE）。
 */
const NOT_REGIONS = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ',
  'AN', 'BU', 'CS', 'DD', 'DY', 'FX', 'HV', 'NH', 'RH', 'SU', 'TP', 'UK', 'VD', 'YD', 'YU', 'ZR']);

const FLAG_RE = /[\u{1F1E6}-\u{1F1FF}]{2}|🏴(?:\u{E0067}\u{E0062}[\u{E0061}-\u{E007A}]+\u{E007F})?|🏳️‍🌈|🏴‍☠️/gu;
const PAIR_RE = /[\u{1F1E6}-\u{1F1FF}]{2}/gu;
const LETTER = /[A-Za-z]/;

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const flagOf = code => String.fromCodePoint(...[...code].map(c => 0x1F1A5 + c.charCodeAt(0)));
const codeOfFlag = f => String.fromCharCode(...[...f].map(c => c.codePointAt(0) - 0x1F1A5));

/** 各地区的 [简体, 繁体, 英文] 名称（代码 → 名称数组）；运行环境不支持时为空表。 */
function intlNames() {
  const out = new Map();
  try {
    const dn = ['zh-Hans', 'zh-Hant', 'en'].map(l => new Intl.DisplayNames(l, { type: 'region', fallback: 'none' }));
    for (let a = 65; a <= 90; a++) {
      for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        if (NOT_REGIONS.has(code)) continue;
        const names = dn.map(d => d.of(code)).filter(Boolean);
        if (names.length) out.set(code, names);
      }
    }
  } catch (e) { out.clear(); }
  return out;
}

let T = null;

/**
 * 首次使用时生成识别表。tokens 按小写名称索引，重名取先登记的地区；edge 表示需要检查字母边界。
 * manual 只做旗帜、地区代码和特殊写法的补充匹配。
 */
function table() {
  if (T) return T;
  const names = intlNames();
  const byCode = new Map(), manual = [], tokens = new Map();
  const addToken = (text, code, edge) => { const k = text.toLowerCase(); if (!tokens.has(k)) tokens.set(k, { code, edge }); };
  const region = (code, over, edge) => {
    const r = { code, flag: over.flag || flagOf(code), label: over.label || (names.get(code) || [])[0] || code };
    byCode.set(code, r);
    for (const n of names.get(code) || []) addToken(n, code, edge && LETTER.test(n));
    return r;
  };
  for (const [code, words, aliases, over = {}] of MANUAL) {
    const r = region(code, over, false);
    const patterns = [];
    for (const w of words) {
      if (w instanceof RegExp) patterns.push(w);
      else addToken(w, code, false);
    }
    const codes = [code, ...aliases].join('|');
    const re = new RegExp('(?:^|[^A-Za-z])(?:(?:' + codes + ')(?![A-Za-z])|(?:' + codes.toLowerCase() + ')(?=[_-]?\\d+(?![\\d.x×])))');
    manual.push({ r, flag: flagOf(code), re, patterns });
  }
  // 系统版本之间的地区更名或简称差异，不改变这些地区的匹配优先级。
  for (const [code, aliases] of Object.entries({
    IO: ['英属印度洋领地', '英屬印度洋領地', 'British Indian Ocean Territory', '查戈斯群岛', '查戈斯群島', 'Chagos Archipelago'],
    GS: ['South Georgia & South Sandwich Islands', 'So. Georgia & So. Sandwich Isl.'],
    SL: ['獅子山', '獅子山共和國'],
  })) {
    if (names.has(code)) names.get(code).push(...aliases);
  }
  for (const code of names.keys()) if (!byCode.has(code)) region(code, {}, true);
  const scan = new RegExp([...tokens.keys()].sort((a, b) => b.length - a.length).map(escapeRe).join('|'), 'gi');
  T = { list: [...byCode.values()], byCode, manual, scan, tokens };
  return T;
}

/** 按名称中首次出现的顺序收集地区代码。 */
function scanNames(s, { scan, tokens }) {
  const hits = new Set();
  if (!tokens.size) return hits;
  scan.lastIndex = 0;
  let m;
  while ((m = scan.exec(s))) {
    const t = tokens.get(m[0].toLowerCase());
    const end = m.index + m[0].length;
    if (t.edge && (LETTER.test(s[m.index - 1] || '') || LETTER.test(s[end] || ''))) { scan.lastIndex = m.index + 1; continue; }
    hits.add(t.code);
  }
  return hits;
}

/** 识别结果按名称缓存：同一批节点会被多条规则反复识别。超过上限时清空，避免长期运行的进程无限增长。 */
const cache = new Map();
const CACHE_LIMIT = 5000;

function detect(s) {
  const t = table();
  const hits = scanNames(s, t);
  for (const { r, flag, re, patterns } of t.manual) {
    if (hits.has(r.code) || s.includes(flag) || re.test(s)) return r;
    for (const pattern of patterns) if (pattern.test(s)) return r;
  }
  for (const f of s.match(PAIR_RE) || []) { const r = t.byCode.get(codeOfFlag(f)); if (r) return r; }
  return t.byCode.get(hits.values().next().value) || null;
}

/** 识别名称所属地区，返回 {code, flag, label} 或 null。 */
export function detectRegion(name) {
  const s = String(name || '');
  if (cache.has(s)) return cache.get(s);
  const hit = detect(s);
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(s, hit);
  return hit;
}

/** 全部地区 [{code, flag, label}]：手工表中的地区按表的顺序在前，其余按代码排列。 */
export function allRegions() { return table().list; }

/**
 * 旗帜规则添加的地区（Symbol 键，展开复制时随节点保留）。某些地区的显示旗帜与别的地区相同（台湾默认显示 🇨🇳），
 * 单凭名称会被识别成后者，之后的规则按这里记下的地区识别。
 */
export const REGION = Symbol('aether.region');

/** 节点所属地区：名称识别不出，或识别结果只是记下的地区的显示旗帜所致时，以记下的地区为准。 */
export function detectNodeRegion(n) {
  const r = detectRegion(n.name);
  const saved = n[REGION] && table().byCode.get(n[REGION]);
  return saved && (!r || r.flag === saved.flag) ? saved : r;
}

export function removeFlags(name) {
  return String(name).replace(FLAG_RE, '').replace(/\s+/g, ' ').trim();
}

export function regionByCode(code) {
  return table().byCode.get(String(code).toUpperCase()) || null;
}
