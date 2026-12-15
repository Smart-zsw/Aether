import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSubscription } from '../../src/nodes/parse/index.js';
import { parseSurgeLine } from '../../src/nodes/parse/surge.js';
import { nodeToSurge } from '../../src/nodes/produce/surge.js';
import { normalizeNode } from '../../src/nodes/model.js';
import { encodeBase64 } from '../../src/util/base64.js';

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

const IGNORE = new Set(['congestion-controller', 'udp-relay-mode', 'up']);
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
