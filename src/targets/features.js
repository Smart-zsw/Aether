/**
 * 客户端能力表：每个客户端（注册表中非附属项的 id）一项，登记识别版本的方式与需要较新版本才支持的特性（分级特性）。
 * 生成器按特性的版本门槛给相关的行标上版本区间（见 gates.js）：版本够的客户端用上新特性，版本不够的自动忽略，
 * 客户端升级后下次更新配置即生效。Quantumult X 的主配置由用户下载、不会自动更新，Quantumult X 升级后需重新下载主配置。
 * 一项分级特性要在这张表中登记，并由生成处报告用到的特性 key：Clash 与 Quantumult X 为生成结果中的 needs
 * （nodeToClash、nodeToQuantumultX），Surge 为 nodeToSurge 中的 feature，以及 [Host] 中别名带 server: 的条目（host-alias-server，见 common.js 的 hostSection；
 * 写入本机 [Host] 时也按它判断本机版本，见 subscriptions/index.js 的 syncHosts）。只在表中登记门槛、不报告的是省略后无法连接的参数
 * （Surge 的 trusttunnel-client-random-prefix，由 nodeToSurge 按目标版本写入或跳过节点）。表中没有的 id 按没有分级特性、识别不出版本处理，即使用最新写法。
 *
 * 每项的字段：
 *   detect(ua)：从 User-Agent 识别 {version}，不是这个客户端时为 null，未设置时总是 null。版本号只认两段或三段点分数字；
 *     Surge 与 Shadowrocket 的 User-Agent 里是构建号而不是版本号，只识别客户端，version 为 null。Loon 的 User-Agent 也可能是构建号
 *     （如 Loon/889），不带点，不会被当作版本号，识别结果为 null。
 *   features：[{key, title, min}]，min 为开始支持的版本，按平台区分时写 {mac, ios}，只有一个平台支持时只写该平台。
 *   base：生成的配置整体要求的最低版本；requires：{key: 版本}，用到时把最低版本提高到该版本的写法（不分级），见 requiredOf。
 *   unknown：识别不出版本时按哪个版本处理，OLDEST（不用任何分级特性）或 NEWEST（全部使用）。
 *   param：是否接受订阅地址中的 client 参数（见 clientOf），未设置时接受。
 *   product：显示识别出的版本时使用的名称，未设置时用客户端名称。
 *   label(v)：导出报告与发布检查中版本号的写法，未设置时原样显示。
 *   gate(min)：版本区间标记使用的门槛，未设置时即 min。
 * Surge 托管配置的版本区间由各台 Surge 按 Core Version 自行判断（主版本 × 1000000 + 次版本 × 1000 + 修订号，按 Mac 版本计，
 * iOS 6.1 与 Mac 6.13 同为 6013000），不经过 User-Agent，也不需要 client 参数。
 */
import { cjkJoin, compareVersion, hasOwn } from '../util/text.js';
import { maxVersion } from './gates.js';

/** 不用任何分级特性。 */
const OLDEST = 0;
/** 使用全部分级特性。 */
const NEWEST = Infinity;

/** 版本号：两段或三段点分数字。 */
const VER = '(\\d+\\.\\d+(?:\\.\\d+)?)';
/** User-Agent 匹配 re 时识别为这个客户端，版本号为 re 的第一个分组（没有分组时为 null）。 */
const detect = re => ua => { const m = re.exec(ua); return m ? { version: m[1] || null } : null; };

/** Surge 版本号 → Core Version（如 6.13.0 → 6013000）。 */
function surgeCore(v) {
  const [a, b, c] = String(v).split('.').map(x => parseInt(x, 10) || 0);
  return String(a * 1000000 + b * 1000 + c);
}

const SURGE_6013 = { mac: '6.13.0', ios: '6.1.0' };

const short = v => String(v).replace(/\.0$/, '');
/** 按平台区分的门槛的写法，如「iOS 6.1 / Mac 6.13」，只有 Mac 支持时为「Mac 6.13」。 */
const platformText = min => (min.ios ? 'iOS ' + short(min.ios) + ' / ' : '') + 'Mac ' + short(min.mac);

const FEATURES = {
  surge: {
    detect: detect(/^Surge(?: iOS| Mac)?\/\d/),
    features: [
      { key: 'tls-fingerprint', title: 'TLS 指纹', min: SURGE_6013 },
      { key: 'ech', title: 'ECH', min: SURGE_6013 },
      { key: 'reality-mldsa65', title: 'REALITY ML-DSA-65 验证', min: SURGE_6013 },
      // Surge iOS 不支持 TrustTunnel
      { key: 'trusttunnel-client-random-prefix', title: 'TrustTunnel client-random-prefix', min: { mac: SURGE_6013.mac } },
      // 手册 dns/local-dns-mapping.md：为别名指定 DNS 服务器
      { key: 'host-alias-server', title: '[Host] 为别名指定 DNS 服务器', min: { mac: '6.10.0', ios: '5.23.0' } },
    ],
    unknown: OLDEST,
    param: false,
    // 门槛是 Core Version，写成对应的 iOS 与 Mac 版本
    label: v => {
      const f = FEATURES.surge.features.find(x => surgeCore(x.min.mac) === String(v));
      return f ? platformText(f.min) : 'Core Version ' + v;
    },
    gate: min => surgeCore(min.mac),
  },
  clash: {
    // Clash 类客户端的 User-Agent 多数只带 App 版本、不带内核版本，按最旧处理会让大量正常节点消失
    detect: detect(new RegExp('^(?:mihomo|clash\\.meta)\\/v?' + VER, 'i')),
    features: [
      { key: 'anytls', title: 'AnyTLS', min: '1.19.3' },
      { key: 'ech', title: 'ECH', min: '1.19.9' },
      { key: 'vless-encryption', title: 'VLESS encryption', min: '1.19.13' },
      { key: 'trusttunnel', title: 'TrustTunnel', min: '1.19.21' },
      { key: 'xhttp', title: 'XHTTP 传输', min: '1.19.22' },
      { key: 'snell-v4', title: 'Snell v4、v5', min: '1.19.26' },
      { key: 'hysteria2-gecko', title: 'Hysteria2 gecko 混淆', min: '1.19.26' },
      { key: 'shadow-tls', title: 'Shadow TLS', min: '1.19.29' },
      { key: 'snell-v6', title: 'Snell v6', min: '1.19.34' },
    ],
    base: '1.19.1',
    requires: { 'domain-wildcard': '1.19.12' },
    unknown: NEWEST,
    product: 'mihomo',
    label: v => '内核 ' + v,
  },
  stash: { detect: detect(new RegExp('^Stash\\/' + VER + ' Clash\\/')), features: [], unknown: NEWEST },
  shadowrocket: { detect: detect(/^Shadowrocket\/\d/), features: [], unknown: NEWEST },
  'quantumult-x': {
    detect: detect(new RegExp('^Quantumult%20X\\/' + VER)),
    features: [{ key: 'hysteria2', title: 'Hysteria2', min: '1.9.0' }],
    unknown: OLDEST,
  },
  loon: { detect: detect(new RegExp('^Loon\\/' + VER)), features: [], unknown: NEWEST },
  surfboard: { detect: detect(new RegExp('^Surfboard\\/' + VER)), features: [], unknown: NEWEST },
  universal: { features: [], unknown: NEWEST },
};

/** 表中没有的 id：没有分级特性，识别不出版本，按最新写法。 */
const NONE = { features: [], unknown: NEWEST };

const entry = id => hasOwn(FEATURES, id) ? FEATURES[id] : NONE;

/** 表中登记的特性，查不到时为 null。 */
const find = (id, key) => entry(id).features.find(x => x.key === key) || null;

/** 配置整体要求的最低版本（base），未登记时为 null。 */
export const baseOf = id => entry(id).base || null;

/** 用到后提高配置最低版本的写法 key 对应的版本（requires），未登记时抛出。 */
export function requiredOf(id, key) {
  const v = (entry(id).requires || {})[key];
  if (!v) throw new Error('未登记的版本要求 ' + id + ' ' + key);
  return v;
}

/** 生成时用到的特性：生成处只报告表中登记的 key，查不到时抛出。 */
function feature(id, key) {
  const f = find(id, key);
  if (!f) throw new Error('未登记的特性 ' + id + ' ' + key);
  return f;
}

/** 订阅地址的 client 参数：「客户端 id/版本号」，如 quantumult-x/1.9.0、clash/1.19.34；版本号只含数字和点，至多四段。 */
const PARAM = /^([a-z0-9-]+)\/(\d{1,6}(?:\.\d{1,6}){0,3})$/;

/**
 * 客户端及其版本：{version, source}，识别不出客户端时为 null。param 为订阅地址中的 client 参数：
 * 参数中的客户端 id 与 id 相同、版本号有效且该客户端接受参数时以参数为准（source 为 param），否则从 User-Agent 识别（source 为 ua）。
 */
export function clientOf(id, ua, param) {
  const e = entry(id), m = typeof param === 'string' ? PARAM.exec(param) : null;
  if (m && m[1] === id && e !== NONE && e.param !== false) return { version: m[2], source: 'param' };
  const c = ua && e.detect ? e.detect(String(ua)) : null;
  return c && Object.assign(c, { source: 'ua' });
}

/** 版本是否来自订阅地址的 client 参数（见 clientOf）。 */
export const fromParam = client => !!client && client.source === 'param';

/** 特性 key 的版本门槛；按平台区分时取 platform 的门槛，没有该平台的门槛时为 null。 */
function minOf(id, key, platform) {
  const min = feature(id, key).min;
  return typeof min === 'string' ? min : min[platform] || null;
}

/** 按哪个版本生成：识别出版本时为该版本，否则按表中的 unknown。 */
export function versionFor(id, client) {
  return client && client.version ? client.version : entry(id).unknown;
}

/** 客户端是否支持特性 key：版本达到门槛；识别不出版本时按表中的 unknown。按平台区分的门槛取 client.platform 的。 */
function supports(id, client, key) {
  const v = versionFor(id, client);
  if (v === NEWEST || v === OLDEST) return v === NEWEST;
  const min = minOf(id, key, client.platform);
  return !!min && compareVersion(v, min) >= 0;
}

/**
 * 客户端支持的分级特性（键的集合）。client 为 {platform, version}：platform 用于按平台区分的门槛（如本机 Surge 的 mac、ios），
 * 订阅应答识别出的客户端（见 clientOf）不带平台。
 */
export function featuresFor(id, client) {
  return new Set(entry(id).features.filter(f => supports(id, client, f.key)).map(f => f.key));
}

/**
 * 特性的显示名称，查不到时为 key 本身：发布内容记录的特性来自生成它的脚本版本，脚本自动更新后、重新生成之前，
 * 其中的 key 可能已不在表中。
 */
export function titleOf(id, key) {
  const f = find(id, key);
  return f ? f.title : key;
}

/**
 * 多个特性（keys 可为数组或集合）的名称按表中顺序连写，最后两项之间用 conj（默认「与」），
 * 如「TLS 指纹与 ECH」「AnyTLS、ECH 与 XHTTP 传输」「TLS 指纹或 ECH」；conj 两侧是字母或数字时加空格（见 cjkJoin）。
 */
export function titlesText(id, keys, conj = '与') {
  const order = entry(id).features.map(f => f.key);
  const t = Array.from(keys).sort((a, b) => order.indexOf(a) - order.indexOf(b)).map(k => titleOf(id, k));
  return t.length < 2 ? t.join('') : cjkJoin(cjkJoin(t.slice(0, -1).join('、'), conj), t[t.length - 1]);
}

/** 版本区间标记中特性 key 的门槛（见 gates.js）。 */
export function gateOf(id, key) {
  const e = entry(id), min = feature(id, key).min;
  return e.gate ? e.gate(min) : min;
}

/** 多个特性（keys 不为空）中门槛最高的一个：{key, at（门槛）, since（见 sinceText）}；门槛相同时取靠前的。 */
export function topFeature(id, keys) {
  const at = maxVersion(keys.map(k => gateOf(id, k)));
  const key = keys.find(k => gateOf(id, k) === at);
  return { key, at, since: sinceText(id, key) };
}

/** 版本号在报告中的写法。 */
export function versionText(id, v) {
  const e = entry(id);
  return e.label ? e.label(v) : String(v);
}

/** 特性起始版本，如「iOS 6.1 / Mac 6.13」「内核 1.19.9」；指定平台时只返回该平台的版本号。 */
export function sinceText(id, key, platform) {
  const f = find(id, key);
  if (!f) return '';
  const min = f.min;
  if (typeof min === 'string') return versionText(id, min);
  return platform ? short(min[platform] || '') : platformText(min);
}

/** 识别出的版本的显示文字，如「Quantumult X 1.9.0」「mihomo 1.19.9」；没有版本时为空。title 为客户端名称。 */
export function clientText(id, client, title) {
  if (!client || !client.version) return '';
  return (entry(id).product || title) + ' ' + client.version;
}
