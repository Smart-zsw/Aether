/** 隐蔽问题的最小复现用例。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProxyLine, proxyNameForLine } from '../../src/surge/parse.js';
import { parseSubscription } from '../../src/nodes/parse/index.js';
import { nodeToSurge } from '../../src/nodes/produce/surge.js';
import { normalizeNode } from '../../src/nodes/model.js';
import { applyOperators, dedupe, SOURCE } from '../../src/nodes/ops/index.js';
import { detectRegion } from '../../src/nodes/ops/regions.js';
import { formToRule } from '../../src/shared/rule-defs.js';
import { parseYaml } from '../../src/util/yaml-parse.js';
import { buildModel, emulateMembers } from '../../src/surge/model.js';
import { buildSurge } from '../../src/targets/surge.js';
import { buildStash } from '../../src/targets/stash.js';
import { buildLoon } from '../../src/targets/loon.js';
import { buildQuantumultX } from '../../src/targets/quantumult-x.js';
import { buildSurfboard } from '../../src/targets/surfboard.js';
import { buildShadowrocket } from '../../src/targets/shadowrocket.js';
import { REASON } from '../../src/targets/reason.js';
import { clashProviderNames } from '../../src/targets/clash-format.js';
import { clashExpr } from '../../src/targets/rules.js';
import { generate } from '../../src/export/generate.js';
import { parseRule, splitSections } from '../../src/surge/parse.js';
import { createRequire } from 'node:module';
import { freshStamps, bumpStamp } from '../../src/runtime/env.js';
import { readSettings, loadSettings, saveSettings } from '../../src/runtime/settings.js';

const createSurgeMock = createRequire(import.meta.url)('../support/surge-mock.cjs');

const N = (name, server = 'a.example.com') => normalizeNode({ name, type: 'trojan', server, port: 443, password: 'p' });

test('[Proxy] 名称写出后能原样读回：含 = 或以注释符开头', () => {
  for (const name of ['HK=1', '#Air | HK', '; x', '// y', 'a "q" b']) {
    const line = proxyNameForLine(name) + ' = trojan, 192.0.2.4, 443, password=p';
    assert.equal(parseProxyLine(line).name, name);
  }
});

test('节点字段中的换行、服务器地址中的逗号被拒绝', () => {
  const r = parseSubscription('trojan://x%0Aevil%20%3D%20socks5%2C%20198.51.100.11%2C%201080@192.0.2.4:443#HK\ntrojan://pw@192.0.2.4%2Cudp-relay%3Dtrue:443#H2');
  assert.equal(r.nodes.length, 0);
  assert.equal(r.errors.length, 2);
});

test('network: tcp 视同默认传输，可以写入 Surge', () => {
  const n = normalizeNode({ name: 'R', type: 'vless', server: 'a.example.com', port: 443, uuid: '11111111-1111-1111-1111-111111111111', network: 'tcp', tls: true });
  assert.ok(nodeToSurge(n).out);
});

test('ShadowTLS 的握手 SNI 不覆盖内层 SNI', () => {
  const [n] = parseSubscription('T = trojan, a.example.com, 443, password=pw, sni=real.example.com, shadow-tls-password=stp, shadow-tls-sni=cover.example.com, shadow-tls-version=3').nodes;
  assert.match(nodeToSurge(n).out, /sni=real\.example\.com.*shadow-tls-sni=cover\.example\.com/);
});

test('YAML 流式集合中值内含引号', () => {
  const y = parseYaml("p:\n  - {name: Let's go, pw: ab'cd}\n  - {name: 5\" HK, pw: x}\n");
  assert.deepEqual(y.p.map(x => x.name), ["Let's go", '5" HK']);
});

test('重名处理的格式缺少 {n} 时自动补上，不会死循环', () => {
  assert.deepEqual(dedupe([N('A'), N('A'), N('A')], { format: ' #' }).map(n => n.name), ['A', 'A #2', 'A #3']);
  assert.equal(formToRule('dedupe', { format: '-' }).args.format, '-{n}');
});

test('条件为空的条件筛选不删节点，表单也不允许保存', () => {
  assert.equal(applyOperators([N('A'), N('B')], [{ type: 'filter.condition', args: { conditions: [], match: 'all', mode: 'drop' } }]).nodes.length, 2);
  assert.throws(() => formToRule('filter.condition', { conditions: '', match: 'all', mode: 'drop' }));
});

test('脚本规则保留节点来源，且读不到 Surge 的脚本接口', () => {
  const src = { id: 's1', name: 'Nebula', tag: 'Nebula' };
  const r = applyOperators([{ ...N('HK 01'), [SOURCE]: src }, { ...N('JP 01'), [SOURCE]: src }],
    [{ type: 'script', args: { code: 'return nodes.filter(n => !/JP/.test(n.name));' } }, { type: 'rename.source', args: {} }]);
  assert.deepEqual(r.nodes.map(n => n.name), ['Nebula | HK 01']);
  globalThis.$argument = 'admin=secret';
  const leak = applyOperators([N('X')], [{ type: 'script', args: { code: 'return nodes.map(n => ({ ...n, name: String(typeof $argument) }));' } }]);
  delete globalThis.$argument;
  assert.equal(leak.nodes[0].name, 'undefined');
});

test('台湾加 🇨🇳 旗帜后，后续规则仍识别为台湾', () => {
  const flag = { type: 'rename.flag', args: { mode: 'add' } };
  assert.deepEqual(applyOperators([N('台北 Hinet 01')], [flag]).nodes.map(n => n.name), ['🇨🇳 台北 Hinet 01']);
  const r = applyOperators([N('香港 HKT 01'), N('台北 Hinet 01')],
    [flag, { type: 'sort.region', args: { regions: ['TW', 'HK'] } }, { type: 'rename.template', args: { template: '{code} {name}' } }]);
  assert.deepEqual(r.nodes.map(n => n.name), ['TW 台北 Hinet 01', 'HK 香港 HKT 01']);
});

test('普通英文单词不被当成地区代码', () => {
  const code = s => (detectRegion(s) || {}).code;
  assert.deepEqual(['Netflix No.2', 'Gaming at 0.5x', 'Relay in BGP', '日本 东京 港区', 'hk01', 'jp-2', '沪港 IPLC'].map(code), [undefined, undefined, undefined, 'JP', 'HK', 'JP', 'HK']);
});

test('兜底展开策略组成员：兄弟策略组引用同一策略组时互不影响', () => {
  const m = buildModel({ sections: {
    Proxy: 'HK1 = trojan, a.example.com, 443, password=p\nUS1 = trojan, b.example.com, 443, password=p',
    'Proxy Group': 'D = select, HK1, US1\nB = select, include-other-group=D, policy-regex-filter=HK\nC = select, include-other-group=D\nA = select, include-other-group="B,C"',
  } });
  assert.deepEqual(emulateMembers(m, m.groups.get('A'), new Set()), ['HK1', 'US1']);
});

test('Surge 导出：去掉指向未导出节点的引用，并按导出结果补 FINAL', () => {
  const m = buildModel({ sections: {
    Proxy: 'WG = wireguard, section-name=Home\nRelay = ss, a.example.com, 443, encrypt-method=aes-128-gcm, password=p, underlying-proxy=WG\nN = trojan, b.example.com, 443, password=p',
    'Proxy Group': 'HomeNet = subnet, default=WG, SSID:MyWifi=DIRECT\nP = select, N, Relay',
    Rule: 'DOMAIN,a.example.com,HomeNet\nDOMAIN,b.example.com,P\nFINAL,WG',
  } });
  const out = buildSurge(m, {}).text;
  assert.doesNotMatch(out, /underlying-proxy=WG/);
  assert.match(out, /HomeNet = subnet, default=REJECT/);
  assert.match(out, /^FINAL,DIRECT$/m);
});

test('只有部分客户端为空的策略组不拦发布，只写进导出报告', () => {
  const r = generate({ sections: {
    Proxy: 'S = snell, a.example.com, 443, psk=p, version=4',
    'Proxy Group': 'G = select, S',
    Rule: 'DOMAIN,a.example.com,G\nFINAL,DIRECT',
  } });
  assert.ok(r.check.ok, r.check.reasons.join('；'));
  for (const target of ['quantumult-x', 'loon']) {
    assert.ok(r.model.report.groups.some(x => x.item === 'G' && x.target === target && x.reason === REASON.empty), target);
  }
});

test('Quantumult X：subnet 组的默认策略不可用时改为 reject，不放行', () => {
  const m = buildModel({ sections: {
    Proxy: 'S = snell, a.example.com, 443, psk=p, version=4',
    'Proxy Group': 'Net = subnet, default = S, SSID:Home = DIRECT',
    Rule: 'FINAL,Net',
  } });
  assert.match(buildQuantumultX(m, {}).text, /^ssid = Net, reject, reject, Home:direct$/m);
});

test('Clash：NOT 之下的 OR 有子规则无法转换时整条放弃', () => {
  const ctx = { minCore: () => {}, rulesetExpr: () => null };
  assert.equal(clashExpr(parseRule('NOT,((OR,((DOMAIN,a.example.com),(USER-AGENT,foo*))))', false), ctx), null);
  assert.equal(clashExpr(parseRule('OR,((DOMAIN,a.example.com),(USER-AGENT,foo*))', false), ctx), 'OR,((DOMAIN,a.example.com))');
});

test('rule-providers 名称：拆分出的名称与另一个规则集的名称相同时不互相覆盖', () => {
  const m = buildModel({ sections: { Rule: 'RULE-SET,https://a.example.com/foo-domain.list,DIRECT\nRULE-SET,https://a.example.com/foo.list,DIRECT' } });
  const nameOf = clashProviderNames(m);
  const a = nameOf('https://a.example.com/foo-domain.list', ['domain'])('domain');
  const b = nameOf('https://a.example.com/foo.list', ['domain', 'classical']);
  assert.equal(new Set([a, b('domain'), b('classical')]).size, 3);
});

test('Stash：前置代理不可用而去掉的节点不留在策略组中', () => {
  const m = buildModel({ sections: {
    Proxy: 'A = trojan, a.example.com, 443, password=p\nB = trojan, b.example.com, 443, password=p',
    'Proxy Group': 'G = select, A, B',
    Rule: 'FINAL,G',
  } });
  const nodeOverrides = new Map([['A', { name: 'A', type: 'trojan', server: 'a.example.com', port: 443, password: 'p', 'dialer-proxy': 'Gone' }]]);
  assert.match(buildStash(m, { nodeOverrides }).text, /"name":"G","type":"select","proxies":\["B"\]/);
});

test('Surfboard、Shadowrocket：内置策略的别名节点按内置策略引用', () => {
  const sections = { Proxy: 'MyDirect = direct', Rule: 'DOMAIN,a.example.com,MyDirect\nFINAL,DIRECT' };
  for (const build of [buildSurfboard, buildShadowrocket]) {
    assert.match(splitSections(build(buildModel({ sections }), {}).text).Rule, /^DOMAIN,a\.example\.com,DIRECT$/m);
  }
});

test('Loon：代理链另起的「（直连）」名称不与已有节点重名', () => {
  const m = buildModel({ sections: {
    Proxy: 'R = trojan, r.example.com, 443, password=p\nA = trojan, a.example.com, 443, password=p, underlying-proxy=R\nA（直连） = trojan, b.example.com, 443, password=p',
    'Proxy Group': 'G = select, A, A（直连）',
    Rule: 'FINAL,G',
  } });
  const names = splitSections(buildLoon(m, {}).text).Proxy.split('\n').filter(Boolean).map(l => l.split(' = ')[0]);
  assert.equal(new Set(names).size, names.length, names.join(' / '));
});

test('带时间戳的计数表：过期丢弃、限量保留最近的，__proto__ 只是普通键', () => {
  const t = Math.floor(Date.now() / 1000);
  const m = freshStamps({ a: { n: 1, t: t - 1000 }, b: { n: 2, t: t - 10 }, c: { n: 3, t: t - 5 } }, 900, 1);
  assert.deepEqual(Object.keys(m), ['c']);
  bumpStamp(m, '__proto__'); bumpStamp(m, '__proto__');
  assert.equal(m['__proto__'].n, 2);
  assert.equal({}.n, undefined);
});

test('只读设置：内容不变时复用解析结果，返回的对象不可修改；可修改的副本互不影响', () => {
  const before = new Set(Object.keys(globalThis));
  const env = createSurgeMock({});
  try {
    env.store['aether.settings'] = JSON.stringify({ token: 't1', globalOps: [{ type: 'dedupe' }] });
    const a = readSettings();
    assert.equal(readSettings(), a);
    assert.throws(() => a.globalOps.push(1));
    const w = loadSettings(); w.token = 't2'; saveSettings(w);
    assert.equal(readSettings().token, 't2');
    assert.notEqual(loadSettings().globalOps, loadSettings().globalOps);
  } finally {
    for (const k of Object.keys(globalThis)) if (!before.has(k)) delete globalThis[k];
  }
});

test('脚本规则：返回的副本保留追踪（可对照改名），同一副本返回两次时第二个是独立的拷贝', () => {
  const r = applyOperators([N('A')], [{ type: 'script', args: { code: 'nodes[0].name = "B"; return [nodes[0], nodes[0]];' } }]);
  assert.deepEqual(r.nodes.map(n => n.name), ['B', 'B']);
  assert.notEqual(r.nodes[0], r.nodes[1]);
  assert.deepEqual(r.steps[0].renamed, [['A', 'B'], ['A', 'B']]);
});

test('旧式 ssid 组的 cellular：各客户端保留蜂窝策略，Surge 不引用未导出的策略', () => {
  const r = generate({ sections: {
    Proxy: 'A = trojan, a.example.com, 443, password=p\nB = trojan, b.example.com, 443, password=p\nWG = wireguard, section-name=Home',
    'Proxy Group': 'Net = ssid, default = A, cellular = B, Home = DIRECT\nNet2 = ssid, default = A, cellular = WG',
    Rule: 'DOMAIN,a.example.com,Net2\nFINAL,Net',
  } });
  const out = id => r.outputs[id].text;
  assert.match(out('surge'), /^Net = ssid, default = A, cellular = B, Home = DIRECT$/m);
  assert.match(out('surge'), /^Net2 = ssid, default=A$/m);
  assert.match(out('clash'), /"name":"Net","type":"select","proxies":\["A","B","DIRECT"\]/);
  assert.match(out('stash'), /"ssid-policy":\{"default":"A","cellular":"B","Home":"DIRECT"\}/);
  assert.match(out('shadowrocket'), /^Net = select, A, B, DIRECT$/m);
  assert.match(out('quantumult-x'), /^ssid = Net, B, A, Home:direct$/m);
  assert.match(out('loon'), /^Net = ssid,default=A,cellular=B,"Home"=DIRECT$/m);
  assert.match(out('surfboard'), /^Net = subnet, default = A, TYPE:CELLULAR = B, SSID:Home = DIRECT$/m);
});

test('Clash、Stash：同一规则集带与不带 no-resolve 引用时只登记一份，非域名类别的引用带上 no-resolve', () => {
  const rulesets = { 'https://r.example.com/foo.list': { text: 'DOMAIN-SUFFIX,foo.example.com\nGEOIP,US\nIP-CIDR,192.0.2.1' } };
  const r = generate({ sections: { Rule: 'RULE-SET,https://r.example.com/foo.list,DIRECT,no-resolve\nRULE-SET,https://r.example.com/foo.list,REJECT\nFINAL,DIRECT' }, rulesets });
  for (const id of ['clash', 'stash']) {
    const text = r.outputs[id].text;
    assert.equal(text.match(/^ {2}"foo-domain":/mg).length, 1, id);
    assert.doesNotMatch(text, /foo-[a-z-]+ 2/, id);
    assert.ok(text.includes('"RULE-SET,foo-classical,DIRECT,no-resolve"') && text.includes('"RULE-SET,foo-domain,DIRECT"'), id);
  }
});

test('Clash：规则集里的逻辑规则引用自身时不会无限递归，按无法转换的行跳过', () => {
  const url = 'https://r.example.com/self.list';
  const r = generate({ sections: { Rule: 'RULE-SET,' + url + ',DIRECT\nFINAL,DIRECT' }, rulesets: { [url]: { text: 'DOMAIN,x.example.com\nAND,((RULE-SET,' + url + '),(PROTOCOL,TCP))' } } });
  assert.ok(r.model.report.rulesets.some(x => x.target === 'clash' && x.reason === REASON.rulesetDropped(1)));
  assert.match(r.outputs.clash.text, /^ {6}- "x\.example\.com"$/m);
});

test('WireGuard：私钥在配置 [Keystore] 中时直接写入导出的段（十六进制转为标准 Base64），在设备钥匙串中时各客户端都不导出；同一段只写一次', () => {
  const HEX = 'f8'.repeat(32);
  const input = () => ({ sections: {
    Proxy: 'KC = wireguard, section-name=Device\nWG = wireguard, section-name=Home\nWG2 = wireguard, section-name=Home',
    'Proxy Group': 'G = select, KC, WG, WG2',
    Rule: 'FINAL,G',
    Keystore: 'home-key = type=wireguard-private-key, base64=' + HEX,
    'WireGuard Device': 'private-key-keystore-name = device-key\nself-ip = 10.0.0.3\npeer = (public-key = PUB, allowed-ips = 0.0.0.0/0, endpoint = k.example.com:51820)',
    'WireGuard Home': 'private-key-keystore-name = home-key\nself-ip = 10.0.0.2\npeer-passthrough-ports = 22\npeer = (public-key = PUB, allowed-ips = 0.0.0.0/0, endpoint = h.example.com:51820)',
  } });
  const r = generate(input(), { exportSecrets: true });
  for (const target of Object.keys(r.outputs)) {
    assert.ok(r.model.report.nodes.some(x => x.item === 'KC' && x.target === target && x.reason === REASON.wireguardKeychain), target);
  }
  for (const id of ['surge', 'surfboard']) {
    const text = r.outputs[id].text;
    assert.doesNotMatch(text, /Device|keystore-name|home-key|peer-passthrough-ports/, id);
    assert.equal(text.match(/^\[WireGuard Home\]$/gm).length, 1, id);
    assert.ok(text.includes('[WireGuard Home]\nprivate-key = ' + Buffer.from(HEX, 'hex').toString('base64') + '\nself-ip = 10.0.0.2\npeer = '), id);
  }
  const off = generate(input());
  assert.ok(off.model.report.nodes.some(x => x.item === 'WG' && x.target === 'surge' && x.reason === REASON.secret));
});
