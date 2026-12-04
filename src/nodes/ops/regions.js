/**
 * 地区识别：从节点名称识别国家或地区，用于地区筛选、旗帜添加与按地区排序。
 * 匹配依据：国旗、中英文名称、常见城市名（不区分大小写），以及 ISO 代码（按单词边界匹配，避免 US 误中 RUS）。
 * 代码为大写时直接识别；小写只在紧跟编号时识别（如 hk01、jp-2，倍率 0.5x 之类不算），以免「No.2」「at」「in」之类的普通单词被当成地区代码。
 * 关键词以 / 开头时按正则使用。
 * 列表顺序即识别优先级：名称同时含多个地区时，取列表中靠前的地区。
 *
 * 每项为 [代码, 显示与添加的旗帜, 名称, 关键词, 代码写法, 识别用的旗帜]；识别用的旗帜缺省时与显示的旗帜相同。
 * 机场名称中原有的台湾旗帜仍可识别，显示与添加为 🇨🇳。
 */

export const REGIONS = [
  ['HK', '🇭🇰', '香港', ['香港', '/港(?![区區口])', 'Hong ?Kong', 'HKG'], ['HK']],
  ['TW', '🇨🇳', '台湾', ['台湾', '台灣', '台北', '新北', '高雄', '彰化', 'Taiwan', 'Taipei'], ['TW', 'TWN'], '🇹🇼'],
  ['MO', '🇲🇴', '澳门', ['澳门', '澳門', 'Macao', 'Macau'], ['MO']],
  ['JP', '🇯🇵', '日本', ['日本', '东京', '東京', '大阪', '埼玉', 'Japan', 'Tokyo', 'Osaka'], ['JP', 'JPN']],
  ['KR', '🇰🇷', '韩国', ['韩国', '韓國', '首尔', '首爾', '春川', 'Korea', 'Seoul'], ['KR', 'KOR']],
  ['SG', '🇸🇬', '新加坡', ['新加坡', '狮城', '獅城', 'Singapore'], ['SG', 'SGP']],
  ['US', '🇺🇸', '美国', ['美国', '美國', '洛杉矶', '洛杉磯', '圣何塞', '聖何塞', '硅谷', '西雅图', '纽约', '紐約', '芝加哥', '达拉斯', '凤凰城', '波特兰', '迈阿密', '亚特兰大', 'United States', 'America', 'Los Angeles', 'San Jose', 'Silicon Valley', 'Seattle', 'New York', 'Chicago', 'Dallas', 'Phoenix', 'Ashburn'], ['US', 'USA']],
  ['CA', '🇨🇦', '加拿大', ['加拿大', '多伦多', '温哥华', '蒙特利尔', 'Canada', 'Toronto', 'Vancouver', 'Montreal'], ['CA', 'CAN']],
  ['GB', '🇬🇧', '英国', ['英国', '英國', '伦敦', '倫敦', 'United Kingdom', 'Britain', 'England', 'London'], ['UK', 'GB', 'GBR']],
  ['DE', '🇩🇪', '德国', ['德国', '德國', '法兰克福', '法蘭克福', 'Germany', 'Frankfurt'], ['DE', 'DEU']],
  ['FR', '🇫🇷', '法国', ['法国', '法國', '巴黎', 'France', 'Paris'], ['FR', 'FRA']],
  ['NL', '🇳🇱', '荷兰', ['荷兰', '荷蘭', '阿姆斯特丹', 'Netherlands', 'Amsterdam'], ['NL', 'NLD']],
  ['IT', '🇮🇹', '意大利', ['意大利', '義大利', '米兰', 'Italy', 'Milan'], ['IT', 'ITA']],
  ['ES', '🇪🇸', '西班牙', ['西班牙', '马德里', 'Spain', 'Madrid'], ['ES', 'ESP']],
  ['CH', '🇨🇭', '瑞士', ['瑞士', '苏黎世', 'Switzerland', 'Zurich'], ['CH', 'CHE']],
  ['SE', '🇸🇪', '瑞典', ['瑞典', '斯德哥尔摩', 'Sweden', 'Stockholm'], ['SE', 'SWE']],
  ['NO', '🇳🇴', '挪威', ['挪威', 'Norway'], ['NO', 'NOR']],
  ['FI', '🇫🇮', '芬兰', ['芬兰', '芬蘭', 'Finland', 'Helsinki'], ['FI', 'FIN']],
  ['DK', '🇩🇰', '丹麦', ['丹麦', 'Denmark'], ['DK', 'DNK']],
  ['IE', '🇮🇪', '爱尔兰', ['爱尔兰', '愛爾蘭', 'Ireland', 'Dublin'], ['IE', 'IRL']],
  ['PL', '🇵🇱', '波兰', ['波兰', '波蘭', 'Poland', 'Warsaw'], ['PL', 'POL']],
  ['AT', '🇦🇹', '奥地利', ['奥地利', '奧地利', 'Austria', 'Vienna'], ['AT', 'AUT']],
  ['BE', '🇧🇪', '比利时', ['比利时', '比利時', 'Belgium'], ['BE', 'BEL']],
  ['PT', '🇵🇹', '葡萄牙', ['葡萄牙', 'Portugal'], ['PT', 'PRT']],
  ['CZ', '🇨🇿', '捷克', ['捷克', 'Czech'], ['CZ', 'CZE']],
  ['HU', '🇭🇺', '匈牙利', ['匈牙利', 'Hungary'], ['HU', 'HUN']],
  ['RO', '🇷🇴', '罗马尼亚', ['罗马尼亚', 'Romania'], ['RO', 'ROU']],
  ['UA', '🇺🇦', '乌克兰', ['乌克兰', '烏克蘭', 'Ukraine'], ['UA', 'UKR']],
  ['MD', '🇲🇩', '摩尔多瓦', ['摩尔多瓦', 'Moldova'], ['MD', 'MDA']],
  ['RU', '🇷🇺', '俄罗斯', ['俄罗斯', '俄羅斯', '莫斯科', 'Russia', 'Moscow'], ['RU', 'RUS']],
  ['TR', '🇹🇷', '土耳其', ['土耳其', '伊斯坦布尔', 'Turkey', 'Türkiye', 'Istanbul'], ['TR', 'TUR']],
  ['IL', '🇮🇱', '以色列', ['以色列', 'Israel'], ['IL', 'ISR']],
  ['AE', '🇦🇪', '阿联酋', ['阿联酋', '阿聯酋', '迪拜', 'United Arab Emirates', 'Dubai'], ['AE', 'UAE', 'ARE']],
  ['IN', '🇮🇳', '印度', ['印度', '孟买', 'India', 'Mumbai'], ['IN', 'IND']],
  ['TH', '🇹🇭', '泰国', ['泰国', '泰國', '曼谷', 'Thailand', 'Bangkok'], ['TH', 'THA']],
  ['VN', '🇻🇳', '越南', ['越南', '胡志明', 'Vietnam', 'Viet Nam'], ['VN', 'VNM']],
  ['MY', '🇲🇾', '马来西亚', ['马来西亚', '馬來西亞', '吉隆坡', 'Malaysia', 'Kuala Lumpur'], ['MY', 'MYS']],
  ['ID', '🇮🇩', '印度尼西亚', ['印度尼西亚', '印尼', '雅加达', 'Indonesia', 'Jakarta'], ['ID', 'IDN']],
  ['PH', '🇵🇭', '菲律宾', ['菲律宾', '菲律賓', '马尼拉', 'Philippines', 'Manila'], ['PH', 'PHL']],
  ['AU', '🇦🇺', '澳大利亚', ['澳大利亚', '澳洲', '悉尼', '墨尔本', 'Australia', 'Sydney', 'Melbourne'], ['AU', 'AUS']],
  ['NZ', '🇳🇿', '新西兰', ['新西兰', '紐西蘭', 'New Zealand'], ['NZ', 'NZL']],
  ['BR', '🇧🇷', '巴西', ['巴西', '圣保罗', 'Brazil', 'Sao Paulo', 'São Paulo'], ['BR', 'BRA']],
  ['AR', '🇦🇷', '阿根廷', ['阿根廷', 'Argentina'], ['AR', 'ARG']],
  ['MX', '🇲🇽', '墨西哥', ['墨西哥', 'Mexico'], ['MX', 'MEX']],
  ['CL', '🇨🇱', '智利', ['智利', 'Chile'], ['CL', 'CHL']],
  ['ZA', '🇿🇦', '南非', ['南非', 'South Africa'], ['ZA', 'ZAF']],
  ['EG', '🇪🇬', '埃及', ['埃及', 'Egypt'], ['EG', 'EGY']],
  ['NG', '🇳🇬', '尼日利亚', ['尼日利亚', 'Nigeria'], ['NG', 'NGA']],
  ['KZ', '🇰🇿', '哈萨克斯坦', ['哈萨克斯坦', 'Kazakhstan'], ['KZ', 'KAZ']],
  ['PK', '🇵🇰', '巴基斯坦', ['巴基斯坦', 'Pakistan'], ['PK', 'PAK']],
  ['BD', '🇧🇩', '孟加拉', ['孟加拉', 'Bangladesh'], ['BD', 'BGD']],
  ['KH', '🇰🇭', '柬埔寨', ['柬埔寨', 'Cambodia'], ['KH', 'KHM']],
  ['MN', '🇲🇳', '蒙古', ['蒙古', 'Mongolia'], ['MN', 'MNG']],
  ['CN', '🇨🇳', '中国', ['中国', '中國', '回国', '回國', '大陆', '大陸', 'China', '上海', '北京', '广州', '深圳', '杭州', '江苏', '浙江'], ['CN', 'CHN']],
];

const FLAG_RE = /[\u{1F1E6}-\u{1F1FF}]{2}|🏴(?:\u{E0067}\u{E0062}[\u{E0061}-\u{E007A}]+\u{E007F})?|🏳️‍🌈|🏴‍☠️/gu;

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordRe = w => (w[0] === '/' ? w.slice(1) : w.split(' ?').map(escapeRe).join(' ?'));
const COMPILED = REGIONS.map(([code, flag, label, words, codes, matchFlag]) => {
  const byWord = new RegExp((matchFlag || flag) + '|' + words.map(wordRe).join('|'), 'i');
  const byCode = new RegExp('(?:^|[^A-Za-z])(?:(?:' + codes.join('|') + ')(?![A-Za-z])|(?:' + codes.join('|').toLowerCase() + ')(?=[_-]?\\d+(?![\\d.x×])))');
  return { code, flag, label, re: { test: s => byWord.test(s) || byCode.test(s) } };
});
const BY_CODE = new Map(COMPILED.map(r => [r.code, r]));
/** 识别结果按名称缓存：同一批节点会被多条规则反复识别。超过上限时清空，避免长期运行的进程无限增长。 */
const cache = new Map();
const CACHE_LIMIT = 5000;

/** 识别名称所属地区，返回 {code, flag, label} 或 null。 */
export function detectRegion(name) {
  const s = String(name || '');
  if (cache.has(s)) return cache.get(s);
  let hit = null;
  for (const r of COMPILED) if (r.re.test(s)) { hit = r; break; }
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(s, hit);
  return hit;
}

/**
 * 旗帜规则添加的地区（Symbol 键，展开复制时随节点保留）。某些地区的显示旗帜与别的地区相同（台湾默认显示 🇨🇳），
 * 单凭名称会被识别成后者，之后的规则按这里记下的地区识别。
 */
export const REGION = Symbol('aether.region');

/** 节点所属地区：名称识别不出，或识别结果只是记下的地区的显示旗帜所致时，以记下的地区为准。 */
export function detectNodeRegion(n) {
  const r = detectRegion(n.name);
  const saved = n[REGION] && BY_CODE.get(n[REGION]);
  return saved && (!r || r.flag === saved.flag) ? saved : r;
}

export function removeFlags(name) {
  return String(name).replace(FLAG_RE, '').replace(/\s+/g, ' ').trim();
}

export function regionByCode(code) {
  return BY_CODE.get(String(code).toUpperCase()) || null;
}
