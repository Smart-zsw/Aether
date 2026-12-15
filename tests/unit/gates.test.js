/** 按客户端版本启用的特性：User-Agent 识别、版本区间行的展开与渲染，以及发布前逐个版本区间的检查。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { generate } from '../../src/export/generate.js';
import { outputAt, selfCheck } from '../../src/export/check.js';
import { check as checkClash } from '../../src/targets/clash.js';
import { clientOf, versionFor } from '../../src/targets/features.js';
import { clientQuery } from '../../src/http/serve.js';
import { gate, renderFor } from '../../src/targets/gates.js';

/** Clash 配置中的节点与策略组（每个一行对象）；节点带 server。 */
const items = text => text.split('\n').filter(l => /^ {2}- \{/.test(l)).map(l => JSON.parse(l.slice(4)));
const nodes = text => items(text).filter(o => o.server).map(o => o.name);
const rules = text => text.split('\n').filter(l => /^ {2}- "/.test(l)).map(l => JSON.parse(l.slice(4)));

test('User-Agent：App 版本与构建号不当作版本，识别不出时按客户端的默认处理', () => {
  // App 版本（clash-verge）与构建号（Loon/889）都识别不出版本：Clash 按最新、Quantumult X 按最旧处理
  assert.equal(clientOf('clash', 'clash-verge/v2.4.0'), null);
  assert.equal(clientOf('loon', 'Loon/889'), null);
  assert.equal(versionFor('clash', clientOf('clash', 'clash-verge/v2.4.0')), Infinity);
  assert.equal(versionFor('quantumult-x', clientOf('quantumult-x', 'Mozilla/5.0')), 0);
});

test('Clash：高内核节点在低版本中去掉，策略组去掉这些成员、规则不写、MATCH 改直连，经它连接的节点一并去掉；每个版本都通过回读检查', () => {
  const r = generate({ sections: {
    Proxy: 'TT = trust-tunnel, tt.example.com, 443, username=u, password=p\nC = trojan, c.example.com, 443, password=p, underlying-proxy=TT\nA = trojan, a.example.com, 443, password=p',
    'Proxy Group': 'Only = select, TT\nMix = select, TT, C, A\nVia = select, A, underlying-proxy=TT',
    Rule: 'DOMAIN,x.example.com,TT\nDOMAIN,y.example.com,Mix\nDOMAIN,z.example.com,Via\nFINAL,TT',
  } });
  assert.deepEqual(r.check.reasons, []);
  const clash = r.outputs.clash;
  const at = v => renderFor(clash.text, v);
  const group = (v, n) => (items(at(v)).find(o => o.name === n) || {}).proxies;

  assert.deepEqual(nodes(at('1.19.20')), ['A']);
  assert.equal(group('1.19.20', 'Only'), undefined);
  assert.deepEqual(group('1.19.20', 'Mix'), ['A']);
  assert.equal(group('1.19.20', 'Via'), undefined);
  assert.deepEqual(rules(at('1.19.20')).filter(x => !/^NETWORK/.test(x)), ['DOMAIN,y.example.com,Mix', 'MATCH,DIRECT']);
  assert.match(at('1.19.20'), /^# 最低 mihomo 内核版本：1\.19\.1$/m);

  assert.deepEqual(nodes(at('1.19.21')), ['TT', 'C', 'A', 'A（经 TT）']);
  assert.deepEqual(group('1.19.21', 'Mix'), ['TT', 'C', 'A']);
  assert.deepEqual(rules(at('1.19.21'))[0], 'DOMAIN,x.example.com,TT');
  assert.match(at('1.19.21'), /^# 最低 mihomo 内核版本：1\.19\.21$/m);
  assert.equal(at(Infinity), at('1.19.21'));
  // 计数按最新版本，较旧版本的节点数由 entries 按版本推出
  assert.equal(clash.nodeCount, 4);
  assert.equal(outputAt(clash, '1.19.20').nodeCount, 1);
});

test('发布前检查：只在部分版本区间出现的问题拦下发布，并注明区间', () => {
  const sections = {
    Proxy: 'TT = trust-tunnel, tt.example.com, 443, username=u, password=p\nA = trojan, a.example.com, 443, password=p',
    'Proxy Group': 'G = select, TT, A',
    Rule: 'FINAL,G',
  };
  const r = generate({ sections });
  assert.deepEqual(r.check.reasons, []);
  // 只在 1.19.21 起的区间引用一个不存在的名称
  const bad = Object.assign({}, r.outputs.clash, { text: r.outputs.clash.text.replace('rules:\n', 'rules:\n' + gate('1.19.21', '', '  - "DOMAIN,g.example.com,Ghost"') + '\n') });
  const checks = Object.fromEntries(Object.keys(r.outputs).map(id => [id, () => []]));
  const res = selfCheck(r.model, Object.assign({}, r.outputs, { clash: bad }), Object.assign(checks, { clash: checkClash }));
  assert.deepEqual(res.reasons, ['Clash 配置引用了未定义的名称（如「Ghost」）（内核 1.19.21 起的版本）']);
});

test('Quantumult X：Hysteria2 节点只提供给 1.9.0 起的版本，策略组、规则与 final 随之调整，每个版本都通过回读检查', () => {
  const r = generate({ sections: {
    Proxy: 'H = hysteria2, h.example.com, 443, password=p, sni=h.example.com\nT = trojan, t.example.com, 443, password=p',
    'Proxy Group': 'Only = select, H\nMix = select, H, T',
    Rule: 'DOMAIN,a.example.com,H\nRULE-SET,LAN,H\nDOMAIN,b.example.com,H\nFINAL,H',
  } });
  assert.deepEqual(r.check.reasons, []);
  const q = r.outputs['quantumult-x'];
  const old = renderFor(q.text, '1.8.9'), cur = renderFor(q.text, '1.9.0');
  assert.ok(!/^static = Only/m.test(old), old);
  assert.match(old, /^static = Mix, T$/m);
  assert.match(old, /^final, direct$/m);
  assert.ok(!/Hysteria2|force-policy=H|, H$|b\.example\.com/m.test(old), old);
  assert.match(cur, /^static = Mix, H, T$/m);
  assert.match(cur, /^host, a\.example\.com, H$/m);
  assert.match(cur, /^final, H$/m);
  assert.match(cur, /Aether-Nodes-Hysteria2\.txt/);
  assert.equal(renderFor(q.extra['quantumult-x-nodes-hysteria2'], 0), '');
  assert.match(renderFor(q.extra['quantumult-x-nodes-hysteria2'], '1.9.0'), /^hysteria2=h\.example\.com:443, .*tag=H$/m);
});

test('Clash：成员全是分级节点的策略组随节点一起分级，逐层传给引用它的策略组，MATCH 在低版本中改为直连', () => {
  const r = generate({ sections: {
    Proxy: 'AT = anytls, at.example.com, 443, password=p',
    'Proxy Group': 'G = select, AT\nOuter = select, G',
    Rule: 'DOMAIN,x.example.com,G\nFINAL,Outer',
  } });
  assert.deepEqual(r.check.reasons, []);
  const old = renderFor(r.outputs.clash.text, 0);
  assert.deepEqual(items(old).map(o => o.name), []);
  assert.deepEqual(rules(old).filter(x => !/^NETWORK/.test(x)), ['MATCH,DIRECT']);
  assert.deepEqual(rules(renderFor(r.outputs.clash.text, Infinity)).filter(x => !/^NETWORK/.test(x)), ['DOMAIN,x.example.com,G', 'MATCH,Outer']);
});

test('Quantumult X：默认策略为 Hysteria2 节点的 ssid 组在低版本中不写，final 改为直连', () => {
  const r = generate({ sections: {
    Proxy: 'H = hysteria2, h.example.com, 443, password=p, sni=h.example.com',
    'Proxy Group': 'S = subnet, default=H',
    Rule: 'FINAL,S',
  } });
  assert.deepEqual(r.check.reasons, []);
  const old = renderFor(r.outputs['quantumult-x'].text, 0);
  assert.match(old, /^final, direct$/m);
  assert.ok(!/^ssid = S/m.test(old), old);
  assert.match(renderFor(r.outputs['quantumult-x'].text, '1.9.0'), /^final, S$/m);
});

test('Clash 回读检查报出残留的版本区间标记', () => {
  const r = generate({ sections: { Proxy: 'A = trojan, a.example.com, 443, password=p', 'Proxy Group': 'G = select, A', Rule: 'FINAL,G' } });
  const left = Object.assign({}, r.outputs.clash, { text: r.outputs.clash.text.replace('rules:\n', 'rules:\n' + gate('1.19.21', '', '  - "DOMAIN,x.example.com,A"') + '\n') });
  assert.ok(checkClash(left).some(x => /控制字符/.test(x)), JSON.stringify(checkClash(left)));
});

test('Quantumult X：规则段不按门槛切开，段内逐行按版本渲染，每个版本区间都检查规则段内容', () => {
  const r = generate({ sections: {
    Proxy: 'H = hysteria2, h.example.com, 443, password=p, sni=h.example.com\nT = trojan, t.example.com, 443, password=p',
    Rule: 'RULE-SET,LAN,T\nDOMAIN,a.example.com,H\nDOMAIN,b.example.com,T\nDOMAIN,c.example.com,H\nFINAL,T',
  } });
  assert.deepEqual(r.check.reasons, []);
  const q = r.outputs['quantumult-x'];
  const segs = v => renderFor(q.text, v).split('\n').filter(l => /rules\/quantumult-x\/s/.test(l));
  assert.equal(segs(0).length, 1);
  assert.deepEqual(segs('1.9.0'), segs(0));
  assert.match(segs(0)[0], /tag=DOMAIN a\.example\.com 等 3 条,/);
  const seg = Object.values(q.rs.segs)[0];
  assert.equal(renderFor(seg, 0), 'host, b.example.com, T\n');
  assert.equal(renderFor(seg, '1.9.0'), 'host, a.example.com, H\nhost, b.example.com, T\nhost, c.example.com, H\n');
});

test('Quantumult X：按名称筛选、只匹配到 Hysteria2 节点的策略组写进导出报告', () => {
  const r = generate({ sections: {
    Proxy: 'HY = hysteria2, h.example.com, 443, password=p, sni=h.example.com\nT = trojan, t.example.com, 443, password=p',
    'Proxy Group': 'G = select, include-all-proxies=true, policy-regex-filter=HY\nAll = select, include-all-proxies=true, policy-regex-filter=.',
    Rule: 'FINAL,G',
  } });
  const notes = r.model.report.approx.filter(x => x.target === 'quantumult-x' && /^(G|All)$/.test(x.item));
  assert.deepEqual(notes.map(x => x.item), ['G']);
  assert.match(notes[0].reason, /1\.9\.0/);
});

test('发布前检查：Surge 只在部分版本区间出现的问题按 iOS 与 Mac 版本写出区间', () => {
  const r = generate({ sections: { Proxy: 'A = trojan, a.example.com, 443, password=p, client-fingerprint=chrome', 'Proxy Group': 'G = select, A', Rule: 'FINAL,G' } });
  const surge = r.outputs.surge;
  const checks = Object.fromEntries(Object.keys(r.outputs).map(id => [id, () => []]));
  checks.surge = out => /Ghost/.test(out.text) ? ['有问题'] : [];
  const bad = Object.assign({}, surge, { text: surge.text + gate('', '6013000', '# Ghost') + '\n' + gate('6013000', '', '# ok') + '\n' });
  const res = selfCheck(r.model, Object.assign({}, r.outputs, { surge: bad }), checks);
  assert.deepEqual(res.reasons, ['Surge 配置有问题（低于 iOS 6.1 / Mac 6.13 的版本）']);
});

test('订阅地址的 client 参数优先于 User-Agent，无效时忽略，Surge 不接受', () => {
  const qx = clientOf('quantumult-x', 'Quantumult%20X/1.8.0', 'quantumult-x/1.9.0');
  assert.equal(versionFor('quantumult-x', qx), '1.9.0');
  assert.equal(qx.source, 'param');
  assert.equal(clientQuery('quantumult-x', qx), '?client=quantumult-x/1.9.0');
  for (const bad of ['clash/1.9.0', 'quantumult-x/1.9.0-beta', 'quantumult-x/', 'quantumult-x/1.9.0&x=1', 'quantumult-x']) {
    const c = clientOf('quantumult-x', 'Quantumult%20X/1.8.0', bad);
    assert.equal(versionFor('quantumult-x', c), '1.8.0', bad);
    assert.equal(clientQuery('quantumult-x', c), '', bad);
  }
  assert.equal(clientOf('surge', 'Surge iOS/3000', 'surge/6.1').source, 'ua');
  assert.equal(clientQuery('surge', clientOf('surge', '', 'surge/6.1')), '');
});
