/** 全项目审查中发现并修复的问题：每条用最小的输入复现，防止再次出现。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseProxyLine, proxyNameForLine } from '../src/surge/parse.js';
import { parseSubscription } from '../src/nodes/parse/index.js';
import { nodeToSurge, mbps } from '../src/nodes/produce/surge.js';
import { normalizeNode } from '../src/nodes/model.js';
import { applyOperators, dedupe, SOURCE } from '../src/nodes/ops/index.js';
import { detectRegion } from '../src/nodes/ops/regions.js';
import { formToRule } from '../src/shared/rule-defs.js';
import { parseYaml } from '../src/util/yaml-parse.js';
import { buildModel, icuRegex, emulateMembers } from '../src/surge/model.js';
import { toSurge } from '../src/targets/surge.js';
import { ruleExprToMihomo } from '../src/targets/mihomo.js';
import { parseRule } from '../src/surge/parse.js';
import { createRequire } from 'node:module';
import { freshStamps, bumpStamp } from '../src/runtime/env.js';
import { readSettings, loadSettings, saveSettings } from '../src/runtime/settings.js';

const createSurgeMock = createRequire(import.meta.url)('../tests/support/surge-mock.cjs');

const N = (name, server = 'a.com') => normalizeNode({ name, type: 'trojan', server, port: 443, password: 'p' });

test('[Proxy] 名称写出后能原样读回：含 = 或以注释符开头', () => {
  for (const name of ['HK=1', '#Air | HK', '; x', '// y', 'a "q" b']) {
    const line = proxyNameForLine(name) + ' = trojan, 1.2.3.4, 443, password=p';
    assert.equal(parseProxyLine(line).name, name);
  }
});

test('节点字段中的换行、服务器地址中的逗号被拒绝', () => {
  const r = parseSubscription('trojan://x%0Aevil%20%3D%20socks5%2C%201.1.1.1%2C%201080@1.2.3.4:443#HK\ntrojan://pw@1.2.3.4%2Cudp-relay%3Dtrue:443#H2');
  assert.equal(r.nodes.length, 0);
  assert.equal(r.errors.length, 2);
});

test('network: tcp 视同默认传输，可以写入 Surge', () => {
  const n = normalizeNode({ name: 'R', type: 'vless', server: 'a.com', port: 443, uuid: '11111111-1111-1111-1111-111111111111', network: 'tcp', tls: true });
  assert.ok(nodeToSurge(n).line);
});

test('带单位的带宽换算为 Mbps', () => {
  assert.deepEqual(['100', '1 Gbps', '500 Kbps', '30 Mbps', 'abc'].map(mbps), [100, 1000, undefined, 30, undefined]);
});

test('ShadowTLS 的握手 SNI 不覆盖内层 SNI', () => {
  const [n] = parseSubscription('T = trojan, a.com, 443, password=pw, sni=real.com, shadow-tls-password=stp, shadow-tls-sni=cover.com, shadow-tls-version=3').nodes;
  assert.match(nodeToSurge(n).line, /sni=real\.com.*shadow-tls-sni=cover\.com/);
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
  const src = { id: 's1', name: 'Flower', tag: 'Flower' };
  const r = applyOperators([{ ...N('HK 01'), [SOURCE]: src }, { ...N('JP 01'), [SOURCE]: src }],
    [{ type: 'script', args: { code: 'return nodes.filter(n => !/JP/.test(n.name));' } }, { type: 'rename.source', args: {} }]);
  assert.deepEqual(r.nodes.map(n => n.name), ['Flower | HK 01']);
  globalThis.$argument = 'admin=secret';
  const leak = applyOperators([N('X')], [{ type: 'script', args: { code: 'return nodes.map(n => ({ ...n, name: String(typeof $argument) }));' } }]);
  delete globalThis.$argument;
  assert.equal(leak.nodes[0].name, 'undefined');
});

test('订阅范围的模板规则可以使用 {tag}（来源在订阅规则之前附上）', () => {
  const r = applyOperators([{ ...N('HK 01'), [SOURCE]: { id: 's1', name: 'F', tag: 'F' } }], [{ type: 'rename.template', args: { template: '[{tag}] {name}' } }]);
  assert.equal(r.nodes[0].name, '[F] HK 01');
});

test('台湾加 🇨🇳 旗帜后，后续规则仍识别为台湾', () => {
  const r = applyOperators([N('🇹🇼 Hinet 01'), N('🇭🇰 HKT 01')],
    [{ type: 'rename.flag', args: { mode: 'add' } }, { type: 'sort.region', args: { regions: ['TW', 'HK'] } }, { type: 'rename.template', args: { template: '{code} {name}' } }]);
  assert.deepEqual(r.nodes.map(n => n.name), ['TW Hinet 01', 'HK HKT 01']);
});

test('普通英文单词不被当成地区代码', () => {
  const code = s => (detectRegion(s) || {}).code;
  assert.deepEqual(['Netflix No.2', 'Gaming at 0.5x', 'Relay in BGP', '日本 东京 港区', 'hk01', 'jp-2', '沪港 IPLC'].map(code), [undefined, undefined, undefined, 'JP', 'HK', 'JP', 'HK']);
});

test('(?i) 前缀转换为不区分大小写', () => {
  assert.ok(icuRegex('(?i)hk').test('HK 01'));
  assert.equal(icuRegex('(['), null);
});

test('兜底展开分组成员：兄弟分组引用同一分组时互不影响', () => {
  const m = buildModel({ sections: {
    Proxy: 'HK1 = trojan, a.com, 443, password=p\nUS1 = trojan, b.com, 443, password=p',
    'Proxy Group': 'D = select, HK1, US1\nB = select, include-other-group=D, policy-regex-filter=HK\nC = select, include-other-group=D\nA = select, include-other-group="B,C"',
  } });
  assert.deepEqual(emulateMembers(m, m.groups.get('A'), new Set()), ['HK1', 'US1']);
});

test('Surge 导出：去掉指向未导出节点的引用，并按导出结果补 FINAL', () => {
  const m = buildModel({ sections: {
    Proxy: 'WG = wireguard, section-name=Home\nRelay = ss, a.com, 443, encrypt-method=aes-128-gcm, password=p, underlying-proxy=WG\nN = trojan, b.com, 443, password=p',
    'Proxy Group': 'HomeNet = subnet, default=WG, SSID:MyWifi=DIRECT\nP = select, N, Relay',
    Rule: 'DOMAIN,a.com,HomeNet\nDOMAIN,b.com,P\nFINAL,WG',
  } });
  const out = toSurge(m, {}).text;
  assert.doesNotMatch(out, /underlying-proxy=WG/);
  assert.match(out, /HomeNet = subnet, default=REJECT/);
  assert.match(out, /^FINAL,DIRECT$/m);
});

test('mihomo：NOT 之下的 OR 有子规则无法转换时整条放弃', () => {
  const ctx = { minCore: () => {}, rulesetExpr: () => null };
  assert.equal(ruleExprToMihomo(parseRule('NOT,((OR,((DOMAIN,a.com),(USER-AGENT,foo*))))', false), ctx), null);
  assert.equal(ruleExprToMihomo(parseRule('OR,((DOMAIN,a.com),(USER-AGENT,foo*))', false), ctx), 'OR,((DOMAIN,a.com))');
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
