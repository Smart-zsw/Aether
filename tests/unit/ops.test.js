import test from 'node:test';
import assert from 'node:assert/strict';
import { applyOperators, dedupe, naturalCompare } from '../../src/nodes/ops/index.js';
import { detectRegion, removeFlags } from '../../src/nodes/ops/regions.js';
import { normalizeNode } from '../../src/nodes/model.js';

const EXTRA = { ss: { cipher: 'aes-128-gcm', password: 'p' }, vless: { uuid: '11111111-2222-3333-4444-555555555555' }, trojan: { password: 'p' } };
const N = (name, type = 'trojan', server = 'a.example.com') => normalizeNode({ name, type, server, port: 443, udp: true, ...EXTRA[type] });
const names = r => r.nodes.map(n => n.name);
const regionCode = s => detectRegion(s)?.code;

test('地区识别', () => {
  assert.deepEqual(['🇭🇰 香港 01', 'HK-IEPL', '🇨🇳 台湾高级 1', 'Japan Tokyo', '美国 圣何塞', 'RUS 01', 'USA 02', 'Plus 03', '新加坡'].map(regionCode), ['HK', 'HK', 'TW', 'JP', 'US', 'RU', 'US', undefined, 'SG']);
  assert.equal(removeFlags('🇭🇰  香港 🇺🇸 01'), '香港 01');
});

test('地区识别覆盖手工表以外的国家和地区：中文、英文与旗帜', () => {
  assert.deepEqual(['立陶宛 01', '爱沙尼亚', '拉脱维亚', '保加利亚', '塞尔维亚', '北马其顿', '伊拉克', '希腊 02', '马耳他', '坦桑尼亚', '阿塞拜疆'].map(regionCode),
    ['LT', 'EE', 'LV', 'BG', 'RS', 'MK', 'IQ', 'GR', 'MT', 'TZ', 'AZ']);
  assert.deepEqual(['Lithuania 01', 'MALTA-2', '🇬🇷 01'].map(regionCode), ['LT', 'MT', 'GR']);
});

test('地区名称：长名称不被其中的短名称误中，手工表以外地区的英文名称按单词边界匹配', () => {
  assert.deepEqual(['赤道几内亚 01', '几内亚 01', '巴布亚新几内亚', '南苏丹', '苏丹', '尼日利亚', '尼日尔', '印度尼西亚 01', '印度 01'].map(regionCode),
    ['GQ', 'GN', 'PG', 'SS', 'SD', 'NG', 'NE', 'ID', 'IN']);
  assert.deepEqual(['Nigeria', 'Niger', 'Dominican Republic', 'Dominica', 'Somalia', 'North Korea', 'Korea 01'].map(regionCode), ['NG', 'NE', 'DO', 'DM', 'SO', 'KP', 'KR']);
  assert.equal(regionCode('马里兰 01'), 'US');
});

test('手工表地区的英文名称与后面的字母连写时也识别', () => {
  assert.deepEqual(['TaiwanHinet', 'JapanIEPL', 'SingaporeBGP', 'GermanyFRA', 'IndiaBGP', 'NetherlandsAMS', 'VietnamHCM'].map(regionCode), ['TW', 'JP', 'SG', 'DE', 'IN', 'NL', 'VN']);
});

test('台湾：名称或台湾旗帜都识别为台湾，显示 🇨🇳', () => {
  for (const s of ['🇹🇼 01', '台灣 01', 'Taiwan 01']) { const r = detectRegion(s); assert.deepEqual([r.code, r.flag], ['TW', '🇨🇳'], s); }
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
  const nodes = [node('剩余流量：188.15 GB'), node('🏠 example.com'), node('若無法更新/使用'), node('請從官網取得最新訂閱'), node('提示'), node('[AnyTLS]🇯🇵 JP 01'), N('🇭🇰 HK 01')];
  assert.deepEqual(names(applyOperators(nodes, [{ type: 'filter.useless' }])), ['[AnyTLS]🇯🇵 JP 01', '🇭🇰 HK 01']);
  assert.deepEqual(names(applyOperators(nodes, [{ type: 'filter.useless', args: { keywords: ['剩余'], website: false, sameServer: false } }])),
    ['🏠 example.com', '若無法更新/使用', '請從官網取得最新訂閱', '提示', '[AnyTLS]🇯🇵 JP 01', '🇭🇰 HK 01']);
});
