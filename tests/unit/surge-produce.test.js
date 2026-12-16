import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSubscription } from '../../src/nodes/parse/index.js';
import { parseSurgeLine } from '../../src/nodes/parse/surge.js';
import { nodeToSurge } from '../../src/nodes/produce/surge.js';
import { nodeToClash } from '../../src/nodes/produce/clash.js';
import { normalizeNode } from '../../src/nodes/model.js';
import { nodeToUniversal } from '../../src/nodes/produce/universal.js';
import { encodeBase64 } from '../../src/util/base64.js';
import { generate } from '../../src/export/generate.js';
import { featuresFor } from '../../src/targets/features.js';
import { REASON } from '../../src/targets/reason.js';

const UUID = '11111111-2222-3333-4444-555555555555';
const SAMPLE_LINKS = [
  'ss://' + encodeBase64('aes-256-gcm:p@ss,w"q', true) + '@192.0.2.4:8388#SS 逗号,引号',
  'ss://2022-blake3-aes-128-gcm:AAECAwQFBgcICQoLDA0ODw%3D%3D@[2001:db8::1]:443#SS2022 v6',
  'ss://' + encodeBase64('aes-128-gcm:pw', true) + '@a.example.com:80/?plugin=obfs-local%3Bobfs%3Dtls%3Bobfs-host%3Dbing.com#SS obfs',
  'ss://' + encodeBase64('2022-blake3-aes-128-gcm:AAECAwQFBgcICQoLDA0ODw==', true) + '@a.example.com:443?plugin=shadow-tls%3Bhost%3Dwww.apple.com%3Bpassword%3Dsp%3Bversion%3D3#SS ShadowTLS',
  'vmess://' + encodeBase64(JSON.stringify({ v: '2', ps: 'VMess ws', add: 'v.example.com', port: '443', id: UUID, aid: '0', scy: 'chacha20-poly1305', net: 'ws', host: 'cdn.example.com', path: '/ray', tls: 'tls', sni: 'v.example.com' })),
  'vless://' + UUID + '@198.51.100.99:443?security=reality&sni=www.microsoft.com&fp=chrome&pbk=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8&sid=0123abcd&flow=xtls-rprx-vision#VLESS Reality',
  'vless://' + UUID + '@a.example.com:443?security=tls&type=grpc&serviceName=gs&sni=a.example.com#VLESS gRPC',
  'vless://' + UUID + '@a.example.com:443?security=tls&type=xhttp&path=%2Fx&host=a.example.com&mode=auto#VLESS xhttp',
  'vless://' + UUID + '@a.example.com:80?type=httpupgrade&path=%2Fu&host=a.example.com#VLESS httpupgrade',
  'trojan://p%40ss@t.example.com:443?sni=t.example.com&type=ws&path=%2Ft&host=t.example.com&allowInsecure=1&alpn=h2%2Chttp%2F1.1#Trojan ws',
  'hysteria2://auth@h.example.com:443,20000-30000/?sni=h.example.com&obfs=salamander&obfs-password=op#HY2 hop',
  'tuic://' + UUID + ':tp@tu.example.com:443?congestion_control=bbr&alpn=h3&sni=tu.example.com#TUIC v5',
  'anytls://apw@any.example.com:443?sni=any.example.com#AnyTLS',
  'socks5://u:p@192.0.2.4:1080#SOCKS',
  'https://u:p@h.example.com:443?sni=h.example.com#HTTPS',
];

const IGNORE = new Set(['congestion-controller', 'udp-relay-mode', 'up', 'surge-client-fingerprint']);
const strip = n => { const o = { ...n }; for (const k of IGNORE) delete o[k]; return o; };

test('链接 → Surge 写法 → 节点：等价', () => {
  const r = parseSubscription(SAMPLE_LINKS.join('\n'));
  assert.equal(r.errors.length, 0, JSON.stringify(r.errors));
  for (const n of r.nodes) {
    const out = nodeToSurge(n, { features: new Set(['tls-fingerprint', 'ech']) });
    assert.ok(out.out, n.name + '：' + out.skip);
    const back = normalizeNode(parseSurgeLine(out.out));
    assert.deepEqual(strip(back), strip(n), n.name + ' → ' + out.out);
  }
});

/** 本机 Surge for Mac 指定版本写入时的生成选项（与 surgeProduceOpts 相同）。 */
const mac = version => ({ features: featuresFor('surge', { platform: 'mac', version }) });

test('REALITY 的 pqv：托管配置新行带 reality-mldsa65-verify、旧行不带，本机按版本写入，通用订阅带上 pqv', () => {
  const PQV = 'VGhpcy1pcy1hLXRlc3QtbWxkc2E2NS1wdWJsaWMta2V5LXZhbHVlXzA';
  const link = 'vless://' + UUID + '@r.example.com:443?security=reality&sni=www.microsoft.com&pbk=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8&sid=01&pqv=' + PQV + '#R';
  const node = parseSubscription(link).nodes[0];
  assert.doesNotMatch(nodeToSurge(node, mac('6.12.0')).out, /mldsa65/);
  assert.match(nodeToSurge(node, mac('6.13.0')).out, new RegExp('reality-mldsa65-verify=' + PQV + ','));
  const r = generate({ sections: { Proxy: nodeToSurge(node, mac('6.12.0')).out, 'Proxy Group': 'G = select, R', Rule: 'FINAL,G' } }, { nodeOverrides: new Map([['R', node]]) });
  const lines = r.outputs.surge.text.split('\n').filter(l => /^(#!REQUIREMENT \S+ )?R = /.test(l));
  assert.equal(lines.length, 2, lines.join('\n'));
  assert.match(lines[0], new RegExp('^#!REQUIREMENT CORE_VERSION>=6013000 R = .*reality-mldsa65-verify=' + PQV + ','));
  assert.match(lines[1], /^R = vless, .*\/\/!REQUIREMENT CORE_VERSION<6013000$/);
  assert.doesNotMatch(lines[1], /mldsa65/);
  assert.match(nodeToUniversal(node).out, new RegExp('[?&]pqv=' + PQV + '(&|#)'));
});

test('Surge 写法的 client-fingerprint（auto、none）写回 Surge 时保留原值并按版本分级，不带进 Clash；指纹被改过时按改后的值', () => {
  for (const fp of ['auto', 'none']) {
    const line = 'T = trojan, t.example.com, 443, password=p, client-fingerprint=' + fp;
    const node = parseSurgeLine(line);
    assert.equal(nodeToSurge(node, mac('6.13.0')).out, line);
    const old = nodeToSurge(node, mac('6.12.0'));
    assert.equal(old.out, 'T = trojan, t.example.com, 443, password=p');
    assert.deepEqual(old.ignored, ['tls-fingerprint']);
    assert.ok(!('surge-client-fingerprint' in nodeToClash(node).out), fp);
    assert.match(nodeToSurge({ ...node, 'client-fingerprint': 'chrome' }, mac('6.13.0')).out, /client-fingerprint=chromium-155$/, fp);
  }
});

test('REALITY 的 ML-DSA-65 公钥：Surge 写法与链接中的标准 Base64 统一为 URL 安全、不带补位符', () => {
  const PBK = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';
  const node = parseSurgeLine('R = vless, r.example.com, 443, username=' + UUID + ', reality-public-key=' + PBK + ', reality-mldsa65-verify=ab+c/d+e==');
  assert.match(nodeToUniversal(node).out, /[?&]pqv=ab-c_d-e(&|#)/);
  assert.match(nodeToSurge(node, mac('6.13.0')).out, /reality-mldsa65-verify=ab-c_d-e(,|$)/);
  const link = 'vless://' + UUID + '@r.example.com:443?security=reality&pbk=' + PBK + '&pqv=ab+c/d+e==#R';
  assert.equal(parseSubscription(link).nodes[0]['reality-opts']['mldsa65-verify'], 'ab-c_d-e');
});

test('TrustTunnel 的 client-random-prefix：本机低于 Mac 6.13 时不写入，Clash、Stash 不导出', () => {
  const line = 'TT = trust-tunnel, tt.example.com, 443, username=u, password=p, client-random-prefix=a1b2/ffff';
  const node = parseSurgeLine(line);
  assert.equal(nodeToSurge(node, mac('6.13.0')).out, line);
  assert.equal(nodeToSurge(node, mac('6.12.0')).skip, REASON.randomPrefix('Surge Mac 6.13'));
  const r = generate({ sections: { Proxy: line, 'Proxy Group': 'G = select, TT', Rule: 'FINAL,G' } });
  for (const target of ['clash', 'stash']) {
    assert.ok(r.model.report.nodes.some(x => x.item === 'TT' && x.target === target && x.reason === REASON.randomPrefix()), target);
  }
});
