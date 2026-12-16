/** Shadowrocket 配置：能力表、节点参数改写与 [General] 写法，生成过程见 surge-dialect.js。 */
import { kvGet } from '../surge/parse.js';
import { REASON } from './reason.js';
import { dnsServers, encryptedDns, ipv6On, tunExcluded } from './common.js';
import { buildSurgeDialect, checkSurgeDialect } from './surge-dialect.js';

const ID = 'shadowrocket';

/** 支持的内置策略（写法与 Surge 相同）。 */
const BUILTINS = { DIRECT: 'DIRECT', REJECT: 'REJECT', 'REJECT-DROP': 'REJECT-DROP', 'REJECT-NO-DROP': 'REJECT-NO-DROP', 'REJECT-TINYGIF': 'REJECT-TINYGIF' };
/** Shadowrocket 的内置策略名，节点与策略组不能使用（不区分大小写比较）。 */
const RESERVED = new Set(['PROXY', 'DIRECT', 'REJECT', 'REJECT-200', 'REJECT-DICT', 'REJECT-ARRAY', 'REJECT-IMG', 'REJECT-TINYGIF', 'REJECT-VIDEO',
  'REJECT-DROP', 'REJECT-NO-DROP', 'TAILSCALE']);

const C = {
  id: ID,
  params: null,
  supported: new Set(['http', 'https', 'socks5', 'socks5-tls', 'ss', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'tuic-v5', 'anytls', 'snell']),
  ssCiphers: null,
  positionalAuth: true,
  rewrite: rewriteParams,
  upstreamParam: 'chain',
  udpOn: new Set(['vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'tuic-v5', 'anytls']),
  builtins: BUILTINS,
  reserved: RESERVED,
  groupTypes: { select: 'select', 'url-test': 'url-test', fallback: 'fallback', 'load-balance': 'random', smart: 'url-test', subnet: 'select', ssid: 'select' },
  groupParams: { 'url-test': ['url', 'interval', 'tolerance', 'timeout'], fallback: ['url', 'interval', 'timeout'], random: ['url', 'interval', 'timeout'],
    'load-balance': ['url', 'interval', 'timeout'] },
  groupCommon: ['hidden'],
  hiddenAsNumber: true,
  persistentLoadBalance: true,
  httpTestUrl: false,
  rulesetOpts: new Set(['no-resolve', 'extended-matching']),
  hostSetKeys: false,
  passthrough: true,
  general: generalLines,
};

export function buildShadowrocket(model, opts) { return buildSurgeDialect(C, model, opts); }

/** 发布前检查，见 checkSurgeDialect。 */
export const check = checkSurgeDialect(C);

/**
 * Shadowrocket 的 [Proxy] 只认一部分 Surge 参数名，以下按在 Shadowrocket 2.2.93 中导入后读取节点 JSON 的实测结果改写：
 * REALITY 写 tls=true、pbk、sid；Hysteria2 混淆写 obfs=salamander、obfs-password；TUIC 的 UUID 写 user，类型只认 tuic；
 * gRPC、XHTTP 写 obfs=grpc / xhttp 并用 obfsParam 传服务名或 Host；TLS 指纹写 tlsProfile；前置代理写 chain（见 upstreamParam）。
 * 端口跳跃在配置文件中无法表示（端口位置只接受单个端口），只保留主端口。
 */
function rewriteParams(type, params) {
  const P = Object.fromEntries(params);
  const approx = [];
  const drop = new Set(['reality-public-key', 'reality-short-id', 'salamander-password', 'gecko-password', 'port-hopping', 'port-hopping-interval',
    'uuid', 'grpc', 'grpc-service-name', 'grpc-mode', 'grpc-authority', 'client-fingerprint', 'ech-config']);
  const out = params.filter(([k]) => !drop.has(k) && !/^xhttp/.test(k));
  const add = (k, v) => { if (v !== undefined && v !== '') out.push([k, String(v)]); };
  const outType = type === 'tuic-v5' ? 'tuic' : type;
  if (P['reality-public-key']) {
    if (!P.tls) add('tls', 'true');
    add('pbk', P['reality-public-key']); add('sid', P['reality-short-id']);
  }
  if (P['gecko-password']) return { skip: '配置中无法写 Hysteria2 的 Gecko 混淆' };
  if (P['salamander-password']) { add('obfs', 'salamander'); add('obfs-password', P['salamander-password']); }
  if (P['port-hopping']) approx.push('端口跳跃无法写入配置，只使用主端口');
  if (outType === 'tuic') add('user', P.uuid);
  if (P.grpc && /^(true|1)$/i.test(P.grpc)) {
    add('obfs', 'grpc'); add('obfsParam', P['grpc-service-name']);
    if (P['grpc-mode'] && P['grpc-mode'] !== 'gun') approx.push(REASON.noEquivalent('grpc-mode=' + P['grpc-mode']));
  }
  if (P.xhttp && /^(true|1)$/i.test(P.xhttp)) {
    add('obfs', 'xhttp'); add('path', P['xhttp-path']); add('obfsParam', P['xhttp-host']);
    if (Object.keys(P).some(k => /^xhttp-/.test(k) && !/^xhttp-(path|host)$/.test(k))) approx.push('XHTTP 只保留路径与 Host');
  }
  if (P['ws-http-upgrade'] && /^(true|1)$/i.test(P['ws-http-upgrade'])) return { skip: '配置中的 HTTPUpgrade 写法未确认' };
  // Surge 的 client-fingerprint 中只有 chromium-155 有对应的 tlsProfile；none 表示不设指纹（与 parse/surge.js 一致），不写 tlsProfile
  const fp = P['client-fingerprint'];
  if (fp && /^chrom/i.test(fp)) add('tlsProfile', 'chrome');
  else if (fp && fp !== 'none') approx.push(REASON.noEquivalent('TLS 指纹 ' + fp));
  if (P['ech-config']) approx.push('ECH 写法与 Surge 不同，已去掉');
  return { type: outType, params: out, approx };
}

/** [General]：普通 DNS 与加密 DNS 合写在 dns-server。 */
function generalLines(model) {
  const get = k => kvGet(model.general, k);
  const out = [];
  const dns = dnsServers(model).concat(encryptedDns(model));
  if (dns.length) out.push('dns-server = ' + dns.join(', '));
  const tunEx = tunExcluded(model);
  if (tunEx) out.push('tun-excluded-routes = ' + tunEx);
  for (const k of ['skip-proxy', 'tun-included-routes', 'hijack-dns', 'always-real-ip', 'udp-policy-not-supported-behaviour', 'use-local-host-item-for-proxy', 'allow-dns-svcb']) {
    if (get(k)) out.push(k + ' = ' + get(k));
  }
  out.push('ipv6 = ' + ipv6On(model));
  return out;
}
