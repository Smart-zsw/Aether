/** 导出报告中各模块共用的说明文案。报告表另有「客户端」列，文案中不写客户端名。 */
import { cjkJoin } from '../util/text.js';

/** 策略组类型的显示名称；表中没有的类型（客户端自有的类型名）原样显示。 */
const GROUP_TYPE_NAME = {
  select: 'Select', 'url-test': 'URL Test', fallback: 'Fallback', 'load-balance': 'Load Balance', smart: 'Smart', subnet: 'Subnet', ssid: 'SSID',
  random: 'Random',
};
const typeName = t => GROUP_TYPE_NAME[t] || t;

export const REASON = {
  policy: p => '策略「' + p + '」不在导出范围内',
  upstream: p => '前置代理「' + p + '」不在导出范围内',
  secret: '包含私钥或登录密码，默认不导出',
  macOnly: type => type + ' 类型仅支持 macOS',
  deviceBound: type => type + ' 策略与设备绑定，不可导出',
  iosUnsupported: type => 'iOS 版不支持 ' + type + ' 类型',
  clientCert: '使用客户端证书（引用 Surge 密钥库），无法导出',
  sshKey: '使用 Surge 密钥库中的私钥认证，无法导出',
  wireguardKeychain: '私钥保存在设备钥匙串中，无法导出',
  wireguardKeystoreInvalid: '引用的密钥库条目不是可用的 WireGuard 私钥',
  unsupportedNode: type => '不支持 ' + type + ' 类型的节点',
  noShareLink: type => type + ' 没有通用的节点链接格式',
  cipher: m => '不支持加密方式 ' + (m || '(空)'),
  vmessCipher: m => '不支持 VMess 加密方式 ' + m,
  ssPlugin: p => '不支持 ss 插件 ' + p,
  httpUpgrade: '不支持 HTTPUpgrade 传输',
  v2rayPluginWsOnly: 'v2ray-plugin 只支持 websocket 模式',
  ech: '不支持 ECH，已去掉',
  mldsa65: '不校验 REALITY 的 ML-DSA-65 签名',
  clientFingerprint: v => '不支持 TLS 指纹 ' + v + '，已去掉',
  /** TrustTunnel 服务器要求 ClientHello 随机数前缀时，不带前缀无法连接；since 为开始支持该参数的版本，省略时表示不支持。 */
  randomPrefix: since => '服务器要求 client-random-prefix，' + (since ? cjkJoin('需要', since) + ' 起的版本' : '不带前缀无法连接'),
  wsHostOnly: 'WebSocket 只保留 Host 头',
  httpHeaders: 'HTTP 代理的自定义请求头无对应项',
  noEquivalent: x => x + ' 无对应项',
  system: 'SYSTEM 规则集仅适用于 Surge',
  localRuleset: '规则集为本地文件',
  unsupportedRule: '不支持这种规则',
  orPartial: 'OR 规则中不支持的条件已去掉',
  empty: '无可用成员，已设为 REJECT',
  subnetDefault: v => '默认策略「' + v + '」不在导出范围内，已改为 REJECT',
  subnetCondition: k => '条件「' + k + '」无法转换或策略不可用，已去掉',
  groupUpstream: '策略组的前置代理（underlying-proxy）无对应项，已去掉',
  groupType: t => '不支持 ' + typeName(t) + ' 类型的策略组',
  /** from 为 Surge 中的类型，to 为客户端中的类型；subnet / ssid 组按 select 写出时，默认策略排在成员首位。 */
  groupAs: (from, to) => typeName(from) + ' 策略组按 ' + typeName(to) + ' 处理'
    + ((from === 'subnet' || from === 'ssid') && to === 'select' ? '，默认策略置于首位' : ''),
  hidden: '不能隐藏策略组',
  encryptedDns: '不支持这种加密 DNS',
  hostAliasServer: '不能为别名指定 DNS 服务器，只保留别名，别名目标按全局 DNS 解析',
  hostAliasProxyServer: '解析节点服务器时不经过别名，原域名直接交给别名指定的 DNS 服务器解析',
  httpTestUrl: '测速地址须为 http，已改用默认地址',
  rulesetUnchecked: '规则集内容不可用，按原地址引用，未检查兼容性',
  rulesetMissing: '规则集内容不可用，无法转换',
  rulesetDropped: n => '有 ' + n + ' 行规则类型不受支持，已跳过',
  ponte: 'Ponte 设备策略无对应项',
  /** 分级特性（见 features.js），同类节点合为一条（见 common.js 的 nodeSummary）：n 为节点数，since 为开始支持的版本，what 为特性名称。 */
  versionParams: (n, since, what) => cjkJoin(n + ' 个节点在', since) + ' 起使用 ' + what + '，更早的版本去掉这些参数照常连接',
  versionNode: (n, since, what) => cjkJoin(n + ' 个节点在', since) + ' 起提供（' + what + '），更早的版本不包含，引用它们的策略组与规则随之调整',
  versionUpstream: (n, since) => cjkJoin(n + ' 个节点的前置代理需要', since) + ' 起的版本，更早的版本不包含这些节点',
  /** 按名称筛选节点的策略组只匹配到分级节点：组按名称动态筛选，照常写出。 */
  versionRegexGroup: (since, what) => cjkJoin('按名称筛选到的节点都在', since) + ' 起提供（' + what + '），更早的版本中这个策略组没有节点',
};
