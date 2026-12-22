/** 订阅附带的节点专用解析：提取、写入本机 [Host] 与导出。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseSubscription } from '../../src/nodes/parse/index.js';
import { buildModel } from '../../src/surge/model.js';
import { clashDns } from '../../src/targets/clash-format.js';
import { fetchSub, saveSubs, syncProxy } from '../../src/subscriptions/index.js';
import { adminAction } from '../../src/api/actions.js';
import { buildClash } from '../../src/targets/clash.js';
import { buildLoon } from '../../src/targets/loon.js';
import { buildShadowrocket } from '../../src/targets/shadowrocket.js';
import { buildSurfboard } from '../../src/targets/surfboard.js';
import { buildSurge } from '../../src/targets/surge.js';
import { renderFor } from '../../src/targets/gates.js';

const createSurgeMock = createRequire(import.meta.url)('../support/surge-mock.cjs');

const DOH = 'https://dns1.doh.example.org:8443/dns-query/uid123, https://dns2.doh.example.org/dns-query/uid123';
const PROFILE = [
  '[General]',
  'dns-server = 223.5.5.5',
  'encrypted-dns-server = ' + DOH,
  '[Proxy]',
  'HK 01 = trojan, node1.node.example.net, 443, password=p',
  'JP 01 = trojan, node2.node.example.net, 443, password=p',
  'US 01 = trojan, 192.0.2.10, 443, password=p',
  '[Host]',
  'node1.node.example.net = uid123.abcde.dns.example.org',
  '*.node.example.net = server:https://doh.example.com/dns-query',
  'node1.node.example.net = 198.51.100.9',
  'other.example.org = uid123.other.dns.example.org',
].join('\n');
const ALIAS_LINE = 'node1.node.example.net = uid123.abcde.dns.example.org, server:' + DOH;

test('提取：别名补上订阅的加密 DNS，按自上而下先匹配者取，只取本订阅节点服务器的条目', () => {
  assert.deepEqual(parseSubscription(PROFILE).hosts, [
    { host: 'node1.node.example.net', alias: 'uid123.abcde.dns.example.org', servers: DOH.split(', ') },
    { host: 'node2.node.example.net', servers: ['https://doh.example.com/dns-query'] },
  ]);
});

/** 在 Surge 替身环境中添加订阅 AIR 并下载，fn(env, sub) 结束后清理替身留下的全局对象。 */
async function withSub(sections, fn) {
  const before = new Set(Object.keys(globalThis));
  const env = createSurgeMock({ sections, resources: { 'https://sub.example.com/air': PROFILE } });
  try {
    const sub = { id: 'air', name: 'AIR', url: 'https://sub.example.com/air', enabled: true, ops: [] };
    saveSubs([sub]);
    await fetchSub(sub);
    await fn(env, sub);
  } finally {
    for (const k of Object.keys(globalThis)) if (!before.has(k)) delete globalThis[k];
  }
}

test('写入本机 [Host]：追加在用户条目之后，用户同键条目优先；订阅删除后只删自己的条目', async () => {
  await withSub({ Proxy: '', Host: '# 我的\nNODE2.node.example.net = 198.51.100.1' }, async env => {
    await syncProxy();
    assert.equal(env.sections.Host, '# 我的\nNODE2.node.example.net = 198.51.100.1\n' + ALIAS_LINE);
    assert.deepEqual(JSON.parse(env.store['aether.substate']).hostSkipped.air.map(x => x.host), ['node2.node.example.net']);
    env.sections.Host += '\nmine.example.com = 203.0.113.1';
    saveSubs([]);
    await syncProxy();
    assert.equal(env.sections.Host, '# 我的\nNODE2.node.example.net = 198.51.100.1\nmine.example.com = 203.0.113.1');
  });
});

test('关闭订阅的专用解析后不写入，已写入的条目随之删除', async () => {
  await withSub({ Proxy: '' }, async (env, sub) => {
    await syncProxy();
    assert.match(env.sections.Host, /^node1\.node\.example\.net = /m);
    saveSubs([Object.assign(sub, { useHosts: false })]);
    await syncProxy();
    assert.equal(env.sections.Host, '');
  });
});

const aliasModel = (line, host = ALIAS_LINE) => buildModel({ sections: { Proxy: line, 'Proxy Group': 'P = select, N', Rule: 'FINAL,P', Host: host } });
const NODE = 'N = trojan, node1.node.example.net, 443, password=p';
const EDGE = 'uid123.abcde.dns.example.org';

test('Clash：节点地址写成别名，专用 DNS 指定给别名，原域名留作 SNI', () => {
  const opts = [{}, { nodeOverrides: new Map([['N', parseSubscription('[Proxy]\n' + NODE).nodes[0]]]) }];
  for (const o of opts) {
    const text = buildClash(aliasModel(NODE), o).text;
    const node = JSON.parse(/^  - (\{"name":"N".*)$/m.exec(text)[1]);
    assert.deepEqual([node.server, node.sni], [EDGE, 'node1.node.example.net']);
    const dns = JSON.parse(/^dns: (.*)$/m.exec(text)[1]);
    assert.deepEqual(dns['proxy-server-nameserver-policy'], { [EDGE]: DOH.split(', ') });
  }
});

test('节点改用别名时保留原来的 SNI 与 WebSocket Host；只匹配第一个 [Host] 条目', () => {
  const nodeOf = (line, host) => JSON.parse(/^  - (\{"name":"N".*)$/m.exec(buildClash(aliasModel(line, host)).text)[1]);
  const ws = nodeOf('N = vmess, node1.node.example.net, 443, username=11111111-2222-3333-4444-555555555555, tls=true, ws=true, sni=cdn.example.com');
  assert.deepEqual([ws.server, ws.servername, ws['ws-opts'].headers.Host], [EDGE, 'cdn.example.com', 'node1.node.example.net']);
  // 关闭 SNI 与没有 SNI 字段的节点：客户端不能把别名当作 SNI 发出
  assert.equal(nodeOf(NODE + ', sni=off').sni, 'node1.node.example.net');
  assert.equal(nodeOf('N = socks5-tls, node1.node.example.net, 443, u, p').server, 'node1.node.example.net');
  assert.equal(nodeOf(NODE, 'node1.* = 198.51.100.7\n' + ALIAS_LINE).server, 'node1.node.example.net');
  assert.equal(nodeOf(NODE, '*.node.example.net = ' + EDGE).server, EDGE);
});

test('Surfboard 与 Shadowrocket：节点地址写成别名，[Host] 为别名指定 DNS；Surge 与 Loon 保留原域名', () => {
  for (const build of [buildSurfboard, buildShadowrocket]) {
    const text = build(aliasModel(NODE)).text;
    assert.match(text, new RegExp('^N = trojan, ' + EDGE + ', 443,.*sni=node1\\.node\\.example\\.net', 'm'));
    assert.ok(text.includes('\n' + EDGE + ' = server:' + DOH.split(', ')[0] + '\n'));
  }
  assert.match(buildSurge(aliasModel(NODE)).text, /^N = trojan, node1\.node\.example\.net,/m);
  assert.match(buildLoon(aliasModel(NODE)).text, /^N = Trojan,node1\.node\.example\.net,/m);
});

test('通配键：不回溯，构造的长键与长域名也很快匹配完', () => {
  const host = 'a'.repeat(40) + '.example.com';
  const t = Date.now();
  assert.deepEqual(parseSubscription('[Proxy]\nX = trojan, ' + host + ', 443, password=p\n[Host]\n' + '*a'.repeat(7) + '*z = 192.0.2.1\n*a*.EXAMPLE.?om = 192.0.2.2').hosts,
    [{ host, ip: ['192.0.2.2'] }]);
  assert.ok(Date.now() - t < 500);
});

test('DNS 服务器：IPv6 写法至少含一个冒号，不含控制字符', () => {
  const p = parseSubscription('[Proxy]\nX = trojan, n.example.net, 443, password=p\n[Host]\nn.example.net = server:beef, cafe, https://d.example.com/q\u0001, [2001:db8::1]:53');
  assert.deepEqual(p.hosts, [{ host: 'n.example.net', servers: ['[2001:db8::1]:53'] }]);
});

test('Clash：只取按域名指定的解析，全局 proxy-server-nameserver 不展开到各节点', () => {
  const yaml = ['proxies:', '  - {name: A, type: trojan, server: a.node.example.net, port: 443, password: p}', '  - {name: B, type: trojan, server: b.node.example.net, port: 443, password: p}',
    'dns:', '  proxy-server-nameserver: [https://ns.example.com/dns-query]', '  proxy-server-nameserver-policy:', '    "a.node.example.net": https://a.example.com/dns-query'].join('\n');
  assert.deepEqual(parseSubscription(yaml).hosts, [{ host: 'a.node.example.net', servers: ['https://a.example.com/dns-query'] }]);
});

const NODE2_LINE = 'node2.node.example.net = server:https://doh.example.com/dns-query';

test('写入本机 [Host]：用户新加的同键条目保留，Aether 的条目让位并列入跳过说明', async () => {
  await withSub({ Proxy: '' }, async env => {
    await syncProxy();
    env.sections.Host += '\nnode1.node.example.net = 203.0.113.7';
    await syncProxy();
    assert.equal(env.sections.Host, 'node1.node.example.net = 203.0.113.7\n' + NODE2_LINE);
    assert.deepEqual(JSON.parse(env.store['aether.substate']).hostSkipped.air.map(x => x.host), ['node1.node.example.net']);
  });
});

test('写入本机 [Host]：只写最终写进 [Proxy] 的节点的服务器域名', async () => {
  await withSub({ Proxy: '' }, async (env, sub) => {
    saveSubs([Object.assign(sub, { ops: [{ type: 'filter.regex', args: { patterns: ['JP'], mode: 'drop' } }] })]);
    await syncProxy();
    assert.equal(env.sections.Host, ALIAS_LINE);
  });
});

test('关闭专用解析时 [Host] 写入失败，操作结果为失败', async () => {
  await withSub({ Proxy: '' }, async env => {
    await syncProxy();
    const api = globalThis.$httpAPI;
    globalThis.$httpAPI = (method, path, body, cb) => method === 'POST' && body && body.name === 'Host' ? cb({ error: 'locked' }) : api(method, path, body, cb);
    const r = await adminAction({}, { do: 'sub-hosts', id: 'air', enabled: false });
    assert.equal(r.ok, false);
    assert.match(r.message, /locked/);
  });
});

test('专用解析索引保存失败后保留待写名单，下次同步仍能清理', async () => {
  await withSub({ Proxy: '', Host: '# 本机' }, async env => {
    const write = globalThis.$persistentStore.write;
    globalThis.$persistentStore.write = (value, key) => key === 'aether.host.index' ? false : write(value, key);
    assert.match((await syncProxy()).hostError, /索引/);
    assert.ok(env.sections.Host.includes(ALIAS_LINE));
    globalThis.$persistentStore.write = write;
    saveSubs([]);
    await syncProxy();
    assert.equal(env.sections.Host, '# 本机');
  });
});

test('导出过滤别名后的私网 DNS，区分加密 DNS、带端口地址与裸 IPv6', () => {
  const servers = ['https://192.168.1.1/dns-query', '[fd00::1]:53', '::1', 'https://[fe80::1]/dns-query', 'https://fd.example.org/q', '2001:db8::1'];
  const Host = servers.map((s, i) => 'n' + i + '.example.net = edge.example.org, server:' + s).join('\n');
  const { hosts } = clashDns(buildModel({ sections: { Host } }), false, 'clash');
  assert.deepEqual(Object.keys(hosts), ['n4.example.net', 'n5.example.net']);
});

test('Surge 托管配置：别名带 server: 的条目按版本写成两行，旧版本只写别名', () => {
  const r = buildSurge(buildModel({ sections: { Host: ALIAS_LINE } }));
  const host = v => renderFor(r.text, v).split('[Host]\n')[1].trim();
  assert.equal(host('6010000'), ALIAS_LINE);
  assert.equal(host('6009000'), 'node1.node.example.net = uid123.abcde.dns.example.org');
  assert.deepEqual(r.features, ['host-alias-server']);
});
