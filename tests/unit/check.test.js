/** 发布前回读检查：各客户端的输出中出现悬空引用、不支持的规则或无法读回的内容时，check 能报出来。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { generate } from '../../src/export/generate.js';
import { splitSections } from '../../src/surge/parse.js';
import { check as checkSurge } from '../../src/targets/surge.js';
import { check as checkClash } from '../../src/targets/clash.js';
import { check as checkStash } from '../../src/targets/stash.js';
import { check as checkShadowrocket } from '../../src/targets/shadowrocket.js';
import { check as checkQuantumultX } from '../../src/targets/quantumult-x.js';
import { check as checkLoon } from '../../src/targets/loon.js';
import { check as checkSurfboard } from '../../src/targets/surfboard.js';
import { check as checkUniversal } from '../../src/targets/universal.js';
import { decodeBase64, encodeBase64 } from '../../src/util/base64.js';
import { CONTROL_CHAR } from '../../src/util/text.js';

const CHECKS = {
  surge: checkSurge, clash: checkClash, stash: checkStash, shadowrocket: checkShadowrocket, 'quantumult-x': checkQuantumultX,
  loon: checkLoon, surfboard: checkSurfboard, universal: checkUniversal,
};

const conf = fs.readFileSync(new URL('../fixtures/sample.conf', import.meta.url), 'utf8').replace('DOMAIN,bad.example.com,OnlyBad\n', '');
const { outputs } = generate({
  sections: splitSections(conf),
  resolvedGroups: { HK: [{ name: 'TROJAN-I' }], US: [{ name: 'VMESS-H' }], Proxies: [{ name: 'HK', isGroup: true }, { name: 'US', isGroup: true }, { name: 'Name, with comma' }] },
  rulesets: {
    'https://rules.example.com/stream.list': { text: 'DOMAIN-SUFFIX,netflix.com\nIP-CIDR,23.246.0.0/18,no-resolve\nUSER-AGENT,Netflix*' },
    'https://rules.example.com/ai.list': { text: 'DOMAIN-SUFFIX,openai.com' },
    'https://rules.example.com/ads.txt': { text: '.ads.example.com' },
  },
});

/** 替换输出正文中的一段（须恰好出现），返回新的输出对象。 */
const edit = (out, from, to) => {
  assert.ok(out.text.includes(from), '样例输出中找不到：' + from);
  return Object.assign({}, out, { text: out.text.replace(from, to) });
};
const qxNodes = (out, fn) => Object.assign({}, out, { extra: Object.assign({}, out.extra, { 'quantumult-x-nodes': fn(out.extra['quantumult-x-nodes']) }) });

/** [客户端, 说明, 改动, 应报出的问题]。 */
const CASES = [
  ['surge', '策略组成员悬空', o => edit(o, 'US = fallback, ', 'US = fallback, Ghost, '), /未定义的名称：「Ghost」/],
  ['surge', '前置代理悬空', o => edit(o, 'underlying-proxy=HTTP-A', 'underlying-proxy=Ghost'), /未定义的名称：「Ghost」/],
  ['surge', '规则集既不是网址也不是内联规则集', o => edit(o, 'FINAL,Final', 'RULE-SET,Missing,DIRECT\nFINAL,Final'), /无效的规则集地址/],
  ['clash', '规则策略悬空', o => edit(o, '"MATCH,Final"', '"MATCH,Ghost"'), /未定义的名称/],
  ['stash', '策略组成员悬空', o => edit(o, '"proxies":["TROJAN-I","VMESS-H"]', '"proxies":["TROJAN-I","Ghost"]'), /未定义的名称/],
  ['shadowrocket', '需要改名的规则类型', o => edit(o, 'FINAL,Final', 'DEST-PORT,80,DIRECT\nFINAL,Final'), /不支持的规则：第 \d+ 行（DEST-PORT）/],
  ['loon', '值未转换成客户端写法（IP-ASN 带 AS、IP-CIDR 缺掩码）', o => edit(o, 'FINAL,Final', 'IP-ASN,AS13335,DIRECT\nIP-CIDR,1.1.1.1,DIRECT\nFINAL,Final'), /不支持的规则：第 \d+ 行（IP-ASN）、第 \d+ 行（IP-CIDR）/],
  ['shadowrocket', 'chain 悬空', o => edit(o, 'chain=HTTP-A', 'chain=Ghost'), /未定义的名称：「Ghost」/],
  ['surfboard', '引用其他客户端格式的 Aether 规则集', o => edit(o, '{{AETHER}}rules/surfboard/lan.list{{/AETHER}}', '{{AETHER}}rules/loon/lan.list{{/AETHER}}'), /无效的规则集地址/],
  ['loon', '代理链的段悬空', o => edit(o, 'Chain-O = HTTP-A,', 'Chain-O = Ghost,'), /未定义的名称：「Ghost」/],
  ['loon', '远程规则的策略悬空', o => edit(o, ',policy=Net,', ',policy=Ghost,'), /未定义的名称：「Ghost」/],
  ['loon', '未登记的 Aether 规则集', o => edit(o, '{{AETHER}}rules/loon/lan.list{{/AETHER}}', '{{AETHER}}rules/loon/r0123456789abcdef.list{{/AETHER}}'), /无效的规则集地址/],
  ['quantumult-x', '策略组成员悬空', o => edit(o, 'static = Final, Proxies', 'static = Final, Ghost'), /未定义的名称：「Ghost」/],
  ['quantumult-x', 'force-policy 悬空', o => edit(o, 'force-policy=Net', 'force-policy=Ghost'), /未定义的名称：「Ghost」/],
  ['quantumult-x', '节点资源中的行无法读回', o => qxNodes(o, t => t + 'vmess=broken\n'), /节点资源「Aether-Nodes\.txt」有无法读回的行/],
  ['quantumult-x', '策略组引用的节点不在任何节点资源中', o => qxNodes(o, t => t.split('\n').filter(l => !/tag=TROJAN-I$/.test(l)).join('\n')), /未定义的名称：「TROJAN-I」/],
  ['universal', '解码后的行无法读回', o => Object.assign({}, o, { text: encodeBase64(decodeBase64(o.text) + '\ntrojan://@:0') }), /无法读回的行/],
];

for (const [id, desc, mutate, expect] of CASES) {
  test('回读检查 ' + id + '：' + desc, () => {
    const before = CHECKS[id](outputs[id]);
    assert.ok(!before.some(r => expect.test(r)), '改动前已有该问题：' + JSON.stringify(before));
    const reasons = CHECKS[id](mutate(outputs[id]));
    assert.ok(reasons.some(r => expect.test(r)), JSON.stringify(reasons));
  });
}

test('Loon：以 #、; 或 // 开头的名称换成全角，所在行不会被当作注释', () => {
  const r = generate({ sections: {
    Proxy: '"#A" = trojan, a.example.com, 443, password=p\n"; B" = trojan, b.example.com, 443, password=p\n"// C" = trojan, c.example.com, 443, password=p',
    'Proxy Group': '"#G" = select, "#A", "; B", "// C"',
    Rule: 'FINAL,"#G"',
  } });
  assert.deepEqual(checkLoon(r.outputs.loon), []);
  assert.match(r.outputs.loon.text, /^＃A = Trojan/m);
});

test('subnet / ssid 组带引号的条件键是条件而不是成员：不误报未定义的名称，条件引用的节点也会导出', () => {
  const r = generate({ sections: {
    Proxy: ['A', 'B', 'C'].map(n => n + ' = trojan, ' + n.toLowerCase() + '.example.com, 443, password=p').join('\n') + '\nX = external, exec = "/bin/echo"',
    'Proxy Group': 'Home = subnet, default = A, "SSID:My Home" = DIRECT, "TYPE:CELLULAR" = B, "SSID:a=b, c" = B, "SSID:Cafe" = X\n'
      + 'Old = ssid, default = A, cellular = C, "My WiFi" = DIRECT',
    Rule: 'DOMAIN,x.example.com,Old\nFINAL,Home',
  } });
  assert.deepEqual(r.check.reasons, []);
  const surge = r.outputs.surge.text;
  assert.match(surge, /^B = trojan/m);
  assert.match(surge, /^C = trojan/m);
  // 条件 X 不导出（external 仅 macOS），改写后带特殊字符的条件键仍加引号
  assert.match(surge, /^Home = subnet, default=A, SSID:My Home=DIRECT, TYPE:CELLULAR=B, "SSID:a=b, c"=B$/m);
  assert.match(r.outputs.loon.text, /^Old = ssid,default=A,cellular=C,"My WiFi"=DIRECT$/m);
});

test('名称中的 C1 控制字符与 U+2028 写出时替换掉，回读检查不误报', () => {
  const r = generate({
    sections: {
      Proxy: '"HK\u0085 01" = trojan, hk.example.com, 443, password=p',
      'Proxy Group': 'Ext = select, policy-path=https://ext.example.com/list\nAll = select, "HK\u0085 01", Ext',
      Rule: 'FINAL,All',
    },
    externalLists: { Ext: { text: 'US\u2028 02 = trojan, us.example.com, 443, password=p' } },
  });
  assert.deepEqual(r.check.reasons, []);
  for (const [id, o] of Object.entries(r.outputs)) {
    const texts = [id === 'universal' ? decodeBase64(o.text) : o.text].concat(Object.values(o.extra || {}));
    for (const t of texts) assert.ok(!/[\u0080-\u009f\u2028\u2029]/.test(t) && !CONTROL_CHAR.test(t.replace(/\n/g, '')), id);
  }
  assert.match(r.outputs.surge.text, /^US {2}02 = trojan/m);
});
