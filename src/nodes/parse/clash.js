/**
 * Clash / mihomo / Stash 的 YAML 订阅：读取 proxies（旧版为 Proxy）列表。
 * 字段与节点模型一致，这里只兼容旧版写法（ws-path / ws-headers、ss 的 obfs / obfs-host 等）。
 */
import { parseYaml } from '../../util/yaml-parse.js';

export function isClashYaml(text) {
  return /^(proxies|Proxy)\s*:/m.test(text) && !/^\s*\[(Proxy|server_local)\]\s*$/m.test(text);
}

/** 解析 YAML 文本，返回 {items: [节点对象], doc}。YAML 语法错误时抛出。 */
export function parseClashYaml(text) {
  const doc = parseYaml(text) || {};
  const list = doc.proxies || doc.Proxy || [];
  if (!Array.isArray(list)) throw new Error('proxies 不是列表');
  return { items: list.map(upgradeLegacy), doc };
}

/** 把旧版 Clash 字段转换为 mihomo 字段。 */
export function upgradeLegacy(p) {
  if (!p || typeof p !== 'object') return p;
  const n = { ...p };
  if (n['ws-path'] !== undefined || n['ws-headers'] !== undefined) {
    n['ws-opts'] = { path: n['ws-path'], headers: n['ws-headers'], ...(n['ws-opts'] || {}) };
    if (!n.network) n.network = 'ws';
    delete n['ws-path']; delete n['ws-headers'];
  }
  if (n.type === 'ss' && n.obfs && !n.plugin) {
    n.plugin = 'obfs';
    n['plugin-opts'] = { mode: n.obfs, host: n['obfs-host'] };
    delete n.obfs; delete n['obfs-host'];
  }
  if (n.type === 'vmess' && n.alterid !== undefined && n.alterId === undefined) { n.alterId = n.alterid; delete n.alterid; }
  return n;
}
