import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUriNode } from '../src/nodes/parse/uri.js';
import { nodeToUri } from '../src/nodes/produce/uri.js';
import { normalizeNode } from '../src/nodes/model.js';
import { encodeBase64 } from '../src/util/base64.js';

const P = s => normalizeNode(parseUriNode(s));
const roundTrip = s => {
  const a = P(s);
  const out = nodeToUri(a);
  assert.ok(out.uri, '应能生成链接：' + JSON.stringify(out));
  assert.deepEqual(P(out.uri), a, '往返不一致：' + out.uri);
  return a;
};
const UUID = '11111111-2222-3333-4444-555555555555';

test('ss：SIP002、2022 明文、旧式、插件、IPv6', () => {
  let n = roundTrip('ss://' + encodeBase64('aes-256-gcm:p@ss:w', true) + '@1.2.3.4:8388#%E9%A6%99%E6%B8%AF%2001');
  assert.deepEqual([n.name, n.cipher, n.password, n.server, n.port], ['香港 01', 'aes-256-gcm', 'p@ss:w', '1.2.3.4', 8388]);
  n = roundTrip('ss://2022-blake3-aes-128-gcm:AAECAwQFBgcICQoLDA0ODw%3D%3D@[2001:db8::1]:443#v6');
  assert.deepEqual([n.cipher, n.password, n.server], ['2022-blake3-aes-128-gcm', 'AAECAwQFBgcICQoLDA0ODw==', '2001:db8::1']);
  n = roundTrip('ss://' + encodeBase64('chacha20-ietf-poly1305:pw@ss.example.com:443') + '#old');
  assert.deepEqual([n.server, n.port, n.password], ['ss.example.com', 443, 'pw']);
  n = roundTrip('ss://' + encodeBase64('aes-128-gcm:pw', true) + '@a.com:80/?plugin=obfs-local%3Bobfs%3Dhttp%3Bobfs-host%3Dbing.com#o');
  assert.deepEqual([n.plugin, n['plugin-opts']], ['obfs', { mode: 'http', host: 'bing.com' }]);
  n = roundTrip('ss://' + encodeBase64('aes-128-gcm:pw', true) + '@a.com:443?plugin=v2ray-plugin%3Bmode%3Dwebsocket%3Btls%3Bhost%3Dv.com%3Bpath%3D%2Fws#v');
  assert.deepEqual(n['plugin-opts'], { mode: 'websocket', tls: true, host: 'v.com', path: '/ws' });
  n = roundTrip('ss://' + encodeBase64('2022-blake3-aes-128-gcm:k', true) + '@a.com:443?plugin=shadow-tls%3Bhost%3Dwww.apple.com%3Bpassword%3Dsp%3Bversion%3D3#st');
  assert.deepEqual(n['plugin-opts'], { host: 'www.apple.com', password: 'sp', version: 3 });
});

test('ssr', () => {
  const b = s => encodeBase64(s, true);
  const n = roundTrip('ssr://' + b('1.2.3.4:443:auth_aes128_md5:aes-256-cfb:tls1.2_ticket_auth:' + b('pw') + '/?obfsparam=' + b('o.com') + '&protoparam=' + b('1:k') + '&remarks=' + b('SSR 节点')));
  assert.deepEqual([n.name, n.protocol, n.obfs, n['obfs-param'], n['protocol-param'], n.password], ['SSR 节点', 'auth_aes128_md5', 'tls1.2_ticket_auth', 'o.com', '1:k', 'pw']);
});

test('vmess：v2rayN JSON、标准链接、小火箭旧格式', () => {
  let n = roundTrip('vmess://' + encodeBase64(JSON.stringify({ v: '2', ps: '美国 ws', add: 'v.example.com', port: '443', id: UUID, aid: '0', scy: 'auto', net: 'ws', type: 'none', host: 'cdn.example.com', path: '/ray?ed=2048', tls: 'tls', sni: 'v.example.com', fp: 'chrome' })));
  assert.deepEqual([n.name, n.network, n['ws-opts'], n.tls, n.servername, n['client-fingerprint']], ['美国 ws', 'ws', { path: '/ray?ed=2048', headers: { Host: 'cdn.example.com' } }, true, 'v.example.com', 'chrome']);
  n = roundTrip('vmess://' + encodeBase64(JSON.stringify({ v: '2', ps: 'grpc', add: '1.1.1.1', port: 443, id: UUID, aid: 0, net: 'grpc', path: 'svc', tls: 'tls' })));
  assert.deepEqual(n['grpc-opts'], { 'grpc-service-name': 'svc' });
  n = P('vmess://' + UUID + '@h.com:8443?security=tls&type=ws&path=%2Fp&host=h.com&sni=h.com#std');
  assert.deepEqual([n.name, n.tls, n.network, n.servername], ['std', true, 'ws', 'h.com']);
  n = P('vmess://' + encodeBase64('auto:' + UUID + '@r.example.com:443') + '?remarks=%E5%B0%8F%E7%81%AB%E7%AE%AD&obfs=websocket&path=/w&obfsParam=r.example.com&tls=1');
  assert.deepEqual([n.name, n.network, n.tls, n['ws-opts'].headers.Host], ['小火箭', 'ws', true, 'r.example.com']);
});

test('vless：REALITY、ws、grpc、xhttp、httpupgrade', () => {
  let n = roundTrip('vless://' + UUID + '@9.9.9.9:443?encryption=none&security=reality&sni=www.microsoft.com&fp=chrome&pbk=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8&sid=0123abcd&flow=xtls-rprx-vision&type=tcp#R');
  assert.deepEqual([n.flow, n['reality-opts'], n.servername, n.tls], ['xtls-rprx-vision', { 'public-key': 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8', 'short-id': '0123abcd' }, 'www.microsoft.com', true]);
  n = roundTrip('vless://' + UUID + '@a.com:443?security=tls&type=ws&host=c.com&path=%2Fws&sni=a.com&alpn=h2%2Chttp%2F1.1#ws');
  assert.deepEqual([n.alpn, n['ws-opts']], [['h2', 'http/1.1'], { path: '/ws', headers: { Host: 'c.com' } }]);
  n = roundTrip('vless://' + UUID + '@a.com:443?security=tls&type=grpc&serviceName=gs#g');
  assert.equal(n['grpc-opts']['grpc-service-name'], 'gs');
  n = roundTrip('vless://' + UUID + '@a.com:443?security=tls&type=xhttp&path=%2Fx&mode=auto#x');
  assert.deepEqual(n['xhttp-opts'], { path: '/x', mode: 'auto' });
  n = roundTrip('vless://' + UUID + '@a.com:80?type=httpupgrade&path=%2Fu&host=a.com#hu');
  assert.equal(n['ws-opts']['v2ray-http-upgrade'], true);
  assert.throws(() => P('vless://' + UUID + '@a.com:443?security=reality#bad'), /公钥/);
});

test('trojan、hysteria2（端口跳跃）、hysteria、tuic、wireguard、anytls', () => {
  let n = roundTrip('trojan://p%40ss@t.com:443?sni=t.com&type=ws&path=%2Ft&host=t.com&allowInsecure=1#T');
  assert.deepEqual([n.password, n.network, n['skip-cert-verify']], ['p@ss', 'ws', true]);
  n = roundTrip('hysteria2://auth@h.com:443,20000-30000/?sni=h.com&obfs=salamander&obfs-password=op&insecure=1#H');
  assert.deepEqual([n.port, n.ports, n.obfs, n['obfs-password'], n['skip-cert-verify']], [443, '443,20000-30000', 'salamander', 'op', true]);
  n = P('hy2://pw@h.com:8443?mport=10000-20000#h');
  assert.deepEqual([n.port, n.ports], [8443, '10000-20000']);
  n = roundTrip('hysteria://h1.com:443?protocol=udp&auth=a&peer=h1.com&upmbps=50&downmbps=100&alpn=h3&obfsParam=x#H1');
  assert.deepEqual([n['auth-str'], n.up, n.down, n.obfs], ['a', '50', '100', 'x']);
  n = roundTrip('tuic://' + UUID + ':tp@tu.com:443?congestion_control=bbr&udp_relay_mode=native&alpn=h3&sni=tu.com#TU');
  assert.deepEqual([n.uuid, n.password, n['congestion-controller'], n.alpn], [UUID, 'tp', 'bbr', ['h3']]);
  n = roundTrip('wireguard://cHJpdg%3D%3D@wg.com:51820?publickey=cHVi&address=10.0.0.2%2F32%2Cfd00%3A%3A2%2F128&reserved=1%2C2%2C3&mtu=1280#WG');
  assert.deepEqual([n['private-key'], n.ip, n.ipv6, n.reserved, n.mtu], ['cHJpdg==', '10.0.0.2', 'fd00::2', [1, 2, 3], 1280]);
  n = roundTrip('anytls://apw@any.com:443?sni=any.com&insecure=1#A');
  assert.deepEqual([n.password, n.sni, n['skip-cert-verify']], ['apw', 'any.com', true]);
});

test('socks、http(s)', () => {
  let n = roundTrip('socks5://u:p@1.2.3.4:1080#S');
  assert.deepEqual([n.type, n.username, n.password], ['socks5', 'u', 'p']);
  n = P('socks://' + encodeBase64('u:p') + '@1.2.3.4:1080#S2');
  assert.deepEqual([n.username, n.password], ['u', 'p']);
  n = roundTrip('https://u:p@h.com:443?sni=h.com#HT');
  assert.deepEqual([n.type, n.tls, n.sni], ['http', true, 'h.com']);
});
