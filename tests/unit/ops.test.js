import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOperators, dedupe, naturalCompare } from '../../src/nodes/ops/index.js';
import { detectRegion, removeFlags } from '../../src/nodes/ops/regions.js';
import { normalizeNode } from '../../src/nodes/model.js';

const EXTRA = { ss: { cipher: 'aes-128-gcm', password: 'p' }, vless: { uuid: '11111111-2222-3333-4444-555555555555' }, trojan: { password: 'p' } };
const N = (name, type = 'trojan', server = 'a.example.com') => normalizeNode({ name, type, server, port: 443, udp: true, ...EXTRA[type] });
const names = r => r.nodes.map(n => n.name);

test('地区识别', () => {
  const code = s => (detectRegion(s) || {}).code;
  assert.deepEqual(['🇭🇰 香港 01', 'HK-IEPL', '🇨🇳 台湾高级 1', 'Japan Tokyo', '美国 圣何塞', 'RUS 01', 'USA 02', 'Plus 03', '新加坡'].map(code), ['HK', 'HK', 'TW', 'JP', 'US', 'RU', 'US', undefined, 'SG']);
  assert.equal(removeFlags('🇭🇰  香港 🇺🇸 01'), '香港 01');
});

test('自然排序与按地区排序保持原有顺序', () => {
  assert.ok(naturalCompare('节点 2', '节点 10') < 0);
  const nodes = [N('美国 10'), N('香港 2'), N('日本 1'), N('香港 10'), N('其他')];
  assert.deepEqual(names(applyOperators(nodes, [{ type: 'sort.region', args: { regions: ['HK', 'JP'] } }])), ['香港 2', '香港 10', '日本 1', '美国 10', '其他']);
});

test('去重：追加的序号与已有名称冲突时继续递增', () => {
  const dup = [N('A'), N('A', 'ss', 'b.example.com'), N('A', 'vless', 'c.example.com'), N('A 2')];
  assert.deepEqual(dedupe(dup).map(n => n.name), ['A', 'A 2', 'A 3', 'A 2 2']);
  assert.deepEqual(dedupe([N('X'), N('X')], { by: 'server', action: 'drop' }).map(n => n.name), ['X']);
});

test('一条规则出错只让它自己不生效，后面的规则照常执行', () => {
  const r = applyOperators([N('a'), N('b')], [{ type: 'filter.regex', args: { patterns: ['('] } }, { type: 'script', args: { code: 'return 1;' } }, { type: 'rename.regex', args: { rules: [{ pattern: 'a', replace: 'x' }] } }]);
  assert.ok(r.steps[0].error && r.steps[1].error);
  assert.deepEqual(names(r), ['x', 'b']);
});

test('信息条目：繁体、网址、同服务器的提示，以及可配置的关键词', () => {
  const same = { server: 'a.example.com', port: 37098, password: 'pw' };
  const node = name => normalizeNode(Object.assign({ name, type: 'anytls' }, same));
  const nodes = [node('剩余流量：188.15 GB'), node('🏠 INFI.pw'), node('若無法更新/使用'), node('請從官網取得最新訂閱'), node('提示'), node('[AnyTLS]🇯🇵 JP 01'), N('🇭🇰 HK 01')];
  assert.deepEqual(names(applyOperators(nodes, [{ type: 'filter.useless' }])), ['[AnyTLS]🇯🇵 JP 01', '🇭🇰 HK 01']);
  assert.deepEqual(names(applyOperators(nodes, [{ type: 'filter.useless', args: { keywords: ['剩余'], website: false, sameServer: false } }])),
    ['🏠 INFI.pw', '若無法更新/使用', '請從官網取得最新訂閱', '提示', '[AnyTLS]🇯🇵 JP 01', '🇭🇰 HK 01']);
});
