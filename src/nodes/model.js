/**
 * 统一节点模型。
 *
 * 节点是一个普通对象，字段命名与 mihomo 的 proxies 配置一致（文档最完整、覆盖协议最多），例如：
 *   { name, type, server, port, udp, tfo, tls, sni, 'skip-cert-verify', alpn, 'client-fingerprint',
 *     network, 'ws-opts', 'grpc-opts', 'h2-opts', 'http-opts', 'xhttp-opts', 'reality-opts', ... }
 * mihomo 没有的字段按同样的风格命名：
 *   'reality-opts' 中的 'mldsa65-verify'：REALITY 服务器的 ML-DSA-65 公钥，即分享链接的 pqv，为 URL 安全、不带补位符的 Base64
 *     （Xray 按这种写法解码 pqv）；
 *   TrustTunnel 的 'client-random-prefix'：ClientHello 随机数前缀，<hex>[/<mask>]；
 *   'surge-client-fingerprint'：来自 Surge 写法的节点中 client-fingerprint 的原值（apple-26、chromium-155、auto、none），生成 Surge 写法时使用，
 *     'client-fingerprint' 为它对应的通用取值，供其他客户端使用。
 * 订阅中的节点由各解析器转换成这种对象，再经 normalizeNode 统一做类型整理与校验；Surge 配置中的节点经 surgeProxyToNode
 * （parse/surge.js）转为同样字段的对象。各生成器读取的都是这两种节点。
 */

import { NODE_TYPES } from './types.js';
import { base64Len } from '../util/base64.js';
import { lineSafe } from '../util/text.js';

/** 各协议的必填字段。tuic 的认证字段视版本而定，单独校验。 */
const REQUIRED = {
  ss: ['cipher', 'password'],
  ssr: ['cipher', 'password', 'obfs', 'protocol'],
  vmess: ['uuid'],
  vless: ['uuid'],
  trojan: ['password'],
  hysteria2: ['password'],
  wireguard: ['private-key'],
  anytls: ['password'],
  snell: ['psk'],
  ssh: ['username'],
  trusttunnel: ['username', 'password'],
};

const OFF_BY_DEFAULT = ['skip-cert-verify', 'tfo', 'fast-open', 'disable-sni', 'reduce-rtt', 'mptcp'];
const TLS_BASED = new Set(['trojan', 'hysteria', 'hysteria2', 'tuic', 'anytls', 'trusttunnel']);
/** 协议本身基于 TLS，不需要 tls 字段。 */
export const isTlsType = type => TLS_BASED.has(type);
const BOOL_FIELDS = ['udp', 'tfo', 'tls', 'skip-cert-verify', 'disable-sni', 'reduce-rtt', 'fast-open', 'mptcp'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PORTS_RE = /^\d{1,5}(-\d{1,5})?(,\d{1,5}(-\d{1,5})?)*$/;

export class NodeError extends Error {}

/** 布尔值归一：接受 true/false/1/0/"true"/"1"/"yes"/"on"。无法判断时返回 undefined。 */
export function toBool(v) {
  if (v === true || v === false) return v;
  if (v === 1 || v === 0) return v === 1;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'off', ''].includes(s)) return false;
  }
  return undefined;
}

export function isUuid(s) { return UUID_RE.test(String(s || '')); }

function cleanName(s) {
  return lineSafe(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

/** 节点里任何字符串字段含控制字符（换行等）都拒绝：写进 Surge 等一行一个定义的配置时会变成额外的行。 */
function hasControlChar(v) {
  if (typeof v === 'string') return /[\u0000-\u001f\u007f]/.test(v);
  if (v && typeof v === 'object') return Object.values(v).some(hasControlChar);
  return false;
}

/** 去掉值为 undefined / null / '' 的字段、空数组与空对象；嵌套对象（*-opts 等）递归处理。 */
function prune(o) {
  for (const k of Object.keys(o)) {
    const v = o[k];
    if (v === undefined || v === null || v === '') delete o[k];
    else if (Array.isArray(v)) { if (!v.length) delete o[k]; }
    else if (typeof v === 'object') { prune(v); if (!Object.keys(v).length) delete o[k]; }
  }
  return o;
}

/**
 * 规范化并校验节点；不合法时抛出 NodeError（信息为中文原因）。
 * 默认返回深拷贝，不改动 input；opts.owned 表示 input 归调用方所有、用完即弃（解析器的中间结果、脚本规则返回的副本），
 * 这时直接在 input 上修改并返回它。
 */
export function normalizeNode(input, opts = {}) {
  if (!input || typeof input !== 'object') throw new NodeError('不是有效的节点对象');
  const orig = { type: input.type, ports: input.ports !== undefined ? input.ports : input.mport };
  const n = opts.owned ? input : JSON.parse(JSON.stringify(input));
  n.type = String(n.type || '').toLowerCase();
  if (n.type === 'socks') n.type = 'socks5';
  if (n.type === 'https') { n.type = 'http'; n.tls = true; }
  if (n.type === 'hy2') n.type = 'hysteria2';
  if (n.type === 'wg') n.type = 'wireguard';
  if (!NODE_TYPES.includes(n.type)) throw new NodeError('不支持的协议类型：' + (orig.type || '空'));
  n.name = cleanName(n.name);
  n.server = String(n.server == null ? '' : n.server).trim().replace(/^\[(.*)\]$/, '$1');
  if (!n.server) throw new NodeError('缺少服务器地址');
  if (/[\s,"'=\[\]]/.test(n.server)) throw new NodeError('服务器地址无效：' + n.server);
  if (hasControlChar(n)) throw new NodeError('字段中含有换行等控制字符');
  if (n.port !== undefined && n.port !== null && n.port !== '') {
    const p = Number(n.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) throw new NodeError('端口无效：' + n.port);
    n.port = p;
  } else if (!(n.type === 'hysteria2' && n.ports)) {
    throw new NodeError('缺少端口');
  }
  if (n.mport !== undefined && n.ports === undefined) n.ports = n.mport;
  delete n.mport;
  if (n.ports !== undefined) {
    n.ports = String(n.ports).replace(/[;/\s]+/g, ',').replace(/,+/g, ',').replace(/^,|,$/g, '');
    if (!PORTS_RE.test(n.ports)) throw new NodeError('端口跳跃范围无效：' + orig.ports);
  }
  // tcp 是各协议的默认传输，等同于不写
  if (n.network === 'tcp') delete n.network;
  for (const f of BOOL_FIELDS) if (n[f] !== undefined) { const b = toBool(n[f]); if (b === undefined) delete n[f]; else n[f] = b; }
  // 关闭即默认值的开关不保留；这些协议本身基于 TLS，不需要 tls 字段
  for (const f of OFF_BY_DEFAULT) if (n[f] === false) delete n[f];
  if (isTlsType(n.type)) delete n.tls;
  for (const f of REQUIRED[n.type] || []) if (n[f] === undefined || n[f] === null || n[f] === '') throw new NodeError('缺少必填字段 ' + f);
  if ((n.type === 'vmess' || n.type === 'vless') && !isUuid(n.uuid)) throw new NodeError('UUID 格式无效');
  if (n.type === 'vmess') {
    n.alterId = Number(n.alterId || 0);
    if (!Number.isInteger(n.alterId) || n.alterId < 0) n.alterId = 0;
    n.cipher = String(n.cipher || 'auto').toLowerCase();
  }
  if (n.type === 'tuic') {
    if (!n.token && !(n.uuid && n.password)) throw new NodeError('TUIC 缺少 token 或 uuid/password');
    if (n.uuid && !isUuid(n.uuid)) throw new NodeError('UUID 格式无效');
  }
  if (n.type === 'snell') n.version = Number(n.version || 1);
  if (typeof n.alpn === 'string') n.alpn = n.alpn.split(',').map(s => s.trim()).filter(Boolean);
  if (n.name === '') n.name = n.type + ' ' + n.server + ':' + (n.port || n.ports);
  for (const k of ['password', 'uuid', 'psk', 'cipher']) if (typeof n[k] === 'number') n[k] = String(n[k]);
  return prune(n);
}

/** 节点的身份键（协议 + 地址 + 端口 + 认证），用于去重。 */
export function nodeIdentity(n) {
  return [n.type, String(n.server).toLowerCase(), n.port || n.ports, n.uuid || n.password || n.psk || n['private-key'] || n['auth-str'] || n.token || n.username || ''].join('|');
}

/** 带宽写法（纯数字为 Mbps，也可带单位如 "1 Gbps"、"500 Kbps"）换算为整数 Mbps；无法识别或不足 1 Mbps 时为 undefined。 */
export function mbps(v) {
  const m = /^\s*(\d+(?:\.\d+)?)\s*([kmgt]?)(?:bps|b)?\s*$/i.exec(String(v == null ? '' : v));
  if (!m) return undefined;
  const r = Number(m[1]) * ({ k: 0.001, m: 1, g: 1000, t: 1e6 }[m[2].toLowerCase()] || 1);
  return r >= 1 ? Math.round(r) : undefined;
}

/**
 * Shadowsocks 2022 的密钥检查：密钥须为标准 Base64，解码后长度与加密方式一致（aes-128 为 16 字节，其余 32 字节），
 * 多段密钥以冒号分隔、逐段检查。不符合时返回原因，其余情况返回 null。
 */
export function ss2022KeyIssue(n) {
  if (!/^2022-/.test(n.cipher)) return null;
  const len = /aes-128/.test(n.cipher) ? 16 : 32;
  return String(n.password).split(':').some(k => base64Len(k) !== len) ? 'SS-2022 密钥不是 ' + len + ' 字节的 Base64 编码' : null;
}
