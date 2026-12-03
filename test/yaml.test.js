import test from 'node:test';
import assert from 'node:assert/strict';
import YAML from 'yaml';
import { parseYaml } from '../src/util/yaml-parse.js';

const same = src => assert.deepEqual(parseYaml(src), YAML.parse(src, { version: "1.2", merge: true, uniqueKeys: false }));

test('块状映射与序列', () => {
  same('a: 1\nb:\n  c: x\n  d: [1, 2]\nlist:\n  - a\n  - b: 2\n    c: 3\n  -\n    - n1\n    - n2\n');
});

test('Clash 订阅的常见写法', () => {
  const src = [
    'port: 7890',
    'proxies:',
    '  - {name: "🇭🇰 香港 01", type: trojan, server: hk.example.com, port: 443, password: "p#w", sni: hk.example.com, udp: true}',
    '  - name: 美国 01',
    '    type: vless',
    '    server: 1.2.3.4',
    '    port: 443',
    '    uuid: 11111111-2222-3333-4444-555555555555',
    '    reality-opts: {public-key: abc, short-id: "0123"}',
    '    ws-opts:',
    '      path: /ws?ed=2048 # 注释',
    '      headers: {Host: v.example.com}',
    '  - { name: \'it\'\'s\', type: ss, server: "::1", port: 8388, cipher: aes-256-gcm, password: "a\\"b" }',
    'proxy-groups:',
    '  - {name: Proxy, type: select, proxies: [美国 01, DIRECT]}',
  ].join('\n');
  same(src);
  assert.equal(parseYaml(src).proxies[1]['reality-opts']['short-id'], '0123');
});

test('标量类型', () => {
  const v = parseYaml('a: 0123\nb: 0x1F\nc: 1.5\nd: ~\ne: True\nf: "007"\ng: 1e3\nh: 12abc\ni: -0\nj: .5');
  assert.deepEqual(v, { a: '0123', b: 31, c: 1.5, d: null, e: true, f: '007', g: 1000, h: '12abc', i: -0, j: 0.5 });
});

test('锚点、别名与合并键', () => {
  same('base: &b\n  type: ss\n  cipher: aes-128-gcm\nproxies:\n  - <<: *b\n    name: n1\n  - {<<: *b, name: n2, cipher: chacha20}\nalias: *b\n');
});

test('块文本', () => {
  same('a: |\n  line1\n  line2\nb: >-\n  folded\n  text\n\n  para\nc: |+\n  keep\n\nd: x\n');
});

test('引号与转义', () => {
  same('a: "tab\\tnl\\nuni\\u4e2d"\nb: \'single \'\' quote\'\nc: "x: y"\nd: url://a/b?c=1#frag\n');
});

test('多文档与注释', () => {
  same('# head\n---\na: 1 # c\n# mid\nb: [1, 2, # inner\n  3]\n');
});
