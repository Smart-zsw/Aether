/**
 * 输出目标注册表：每类客户端一项。新增客户端时在此登记，并在导出流程中生成对应内容。
 * body(cur, ctx) 返回响应内容；ctx = {url: 本类订阅的完整地址}。
 */
const enc = encodeURIComponent;

export const TARGETS = [
  {
    id: 'surge', file: 'Aether.conf', title: 'Surge', desc: '托管配置，包含节点、策略组与规则',
    contentType: 'text/plain; charset=utf-8',
    body: (cur, ctx) => '#!MANAGED-CONFIG ' + ctx.url + ' interval=86400 strict=false\n' + cur.surge,
    importLink: url => 'surge:///install-config?url=' + enc(url),
    importLabel: '导入到 Surge',
  },
  {
    id: 'clash', file: 'Aether.yaml', title: 'Clash', desc: '适用于 mihomo 内核的完整配置，包含节点、策略组与规则',
    contentType: 'text/yaml; charset=utf-8',
    headers: { 'profile-update-interval': '24' },
    body: cur => cur.mihomo,
    importLink: url => 'clash://install-config?name=Aether&url=' + enc(url),
    importLabel: '导入到 Clash',
  },
  {
    id: 'v2ray', file: 'Aether.txt', title: '通用订阅', desc: 'Base64 编码的节点链接，仅包含节点，适用于只导入节点的客户端与路由器插件',
    contentType: 'text/plain; charset=utf-8',
    body: cur => cur.v2ray || '',
    importLink: null,
  },
];

export function targetByFile(file) { return TARGETS.find(t => t.file === file) || null; }
