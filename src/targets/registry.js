/**
 * 客户端注册表：每个订阅文件一项。id 是发布内容 cur.body 的键；非附属项的 id 同时是订阅地址中的目录名、计数 counts.byTarget 与能力表（features.js）的键。
 * file 为订阅地址中的路径（<目录>/<文件名>）；body(cur, ctx) 返回应答正文（ctx = {url: 本文件的完整订阅地址}），未提供时为 cur.body[id]。
 * aux 为所属客户端的 id：附属文件由所属客户端一并生成，不在客户端列表中单独展示，拉取记录与版本识别都按所属客户端。
 * 正文可带版本区间标记，应答时按所属客户端的版本渲染（订阅地址的 client 参数或 User-Agent，见 serve.js）。
 */
const enc = encodeURIComponent;
const TEXT = 'text/plain; charset=utf-8';
const YAML = 'text/yaml; charset=utf-8';

/** Surge 写法的托管配置首行：客户端据此定期从订阅地址更新。 */
const managed = id => (cur, ctx) => '#!MANAGED-CONFIG ' + ctx.url + ' interval=86400 strict=false\n' + cur.body[id];

export const TARGETS = [
  {
    id: 'surge', file: 'surge/Aether.conf', title: 'Surge', desc: '托管配置，包含节点、策略组与规则',
    contentType: TEXT,
    body: managed('surge'),
    importLink: url => 'surge:///install-config?url=' + enc(url),
  },
  {
    id: 'clash', file: 'clash/Aether.yaml', title: 'Clash', desc: '适用于 mihomo 内核的完整配置，包含节点、策略组与规则',
    contentType: YAML,
    headers: { 'profile-update-interval': '24' },
    importLink: url => 'clash://install-config?name=Aether&url=' + enc(url),
  },
  {
    id: 'stash', file: 'stash/Aether.yaml', title: 'Stash', desc: '托管配置，包含节点、策略组与规则',
    contentType: YAML,
    headers: { 'profile-update-interval': '24' },
    body: (cur, ctx) => '#SUBSCRIBED ' + ctx.url + '\n' + cur.body.stash,
    importLink: url => 'stash://install-config?url=' + enc(url),
  },
  {
    id: 'shadowrocket', file: 'shadowrocket/Aether.conf', title: 'Shadowrocket', desc: '配置文件，包含节点、策略组与规则',
    contentType: TEXT,
    body: (cur, ctx) => cur.body.shadowrocket.replace('[General]\n', '[General]\nupdate-url = ' + ctx.url + '\n'),
    importLink: url => 'shadowrocket://config/add/' + url,
  },
  {
    id: 'quantumult-x', file: 'quantumult-x/Aether.conf', title: 'Quantumult X',
    desc: '主配置包含策略组、DNS，以及第一个规则集之前的规则与 final；节点与其余规则为远程资源，随 Surge 自动更新；策略组变化或 Quantumult X 升级后需重新下载主配置',
    contentType: TEXT,
  },
  {
    id: 'loon', file: 'loon/Aether.lcf', title: 'Loon', desc: '托管配置，包含节点、策略组与规则',
    contentType: TEXT,
    importLink: url => 'loon://import?sub=' + enc(url),
  },
  {
    id: 'surfboard', file: 'surfboard/Aether.conf', title: 'Surfboard', desc: '适用于 Android 的托管配置，包含节点、策略组与规则',
    contentType: TEXT,
    body: managed('surfboard'),
    importLink: url => 'surfboard:///install-config?url=' + enc(url),
  },
  {
    id: 'universal', file: 'universal/Aether.txt', title: '通用订阅', desc: 'Base64 编码的节点链接，仅包含节点，适用于只导入节点的客户端与路由器插件',
    contentType: TEXT,
  },
  // Hysteria2 节点单独成一份资源：Quantumult X 1.9.0 起才支持 Hysteria2，更早的版本遇到其中一行就把整份资源判为无效。
  // 客户端的版本同时决定主配置中是否引用这份资源，以及引用 Hysteria2 节点的策略组、规则与 final 的写法
  { id: 'quantumult-x-nodes', aux: 'quantumult-x', file: 'quantumult-x/Aether-Nodes.txt', title: 'Quantumult X 节点', contentType: TEXT },
  { id: 'quantumult-x-nodes-hysteria2', aux: 'quantumult-x', file: 'quantumult-x/Aether-Nodes-Hysteria2.txt', title: 'Quantumult X Hysteria2 节点', contentType: TEXT },
];

const byId = id => {
  const t = TARGETS.find(x => x.id === id);
  if (!t) throw new Error('未登记的客户端 ' + id);
  return t;
};

/** 客户端的显示名称。 */
export const titleOf = id => byId(id).title;

/** 订阅文件在订阅地址中的路径。 */
export const fileOf = id => byId(id).file;

export function targetByFile(file) { return TARGETS.find(t => t.file === file) || null; }

/** 应答正文（带版本区间标记）。 */
export function bodyOf(id, cur, ctx) {
  const t = byId(id);
  return t.body ? t.body(cur, ctx) : cur.body[id];
}
