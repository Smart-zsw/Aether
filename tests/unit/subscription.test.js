import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSubscription } from '../../src/nodes/parse/index.js';
import { encodeBase64 } from '../../src/util/base64.js';
import { infoFromNames, totalUserinfo, trafficFromInfo } from '../../src/subscriptions/traffic.js';

const G = 1024 ** 3;
const trafficOf = (userinfo, names, manual) => trafficFromInfo(userinfo, infoFromNames(names), manual);

const UUID = '11111111-2222-3333-4444-555555555555';
const names = r => r.nodes.map(n => n.type + ':' + n.name);

test('Clash YAML（含旧字段）', () => {
  const r = parseSubscription([
    'proxies:',
    '  - {name: "🇭🇰 香港 01", type: trojan, server: hk.example.com, port: 443, password: pw, sni: hk.example.com}',
    '  - {name: old-vmess, type: vmess, server: v.example.com, port: 443, uuid: ' + UUID + ', alterId: 0, cipher: auto, network: ws, ws-path: /p, ws-headers: {Host: v.example.com}}',
    '  - {name: old-ss, type: ss, server: s.example.com, port: 8388, cipher: aes-128-gcm, password: p, obfs: http, obfs-host: bing.com}',
    '  - {name: bad, type: vless, server: b.example.com, port: 443, uuid: not-uuid}',
    'proxy-groups: []',
  ].join('\n'));
  assert.equal(r.format, 'clash');
  assert.deepEqual(names(r), ['trojan:🇭🇰 香港 01', 'vmess:old-vmess', 'ss:old-ss']);
  assert.deepEqual(r.nodes[1]['ws-opts'], { path: '/p', headers: { Host: 'v.example.com' } });
  assert.deepEqual(r.nodes[2]['plugin-opts'], { mode: 'http', host: 'bing.com' });
  assert.deepEqual(r.errors.map(e => [e.line, e.reason]), [['proxies[3]', 'UUID 格式无效']]);
});

test('Base64 链接列表（多层编码）与混合行', () => {
  const list = ['trojan://pw@t.example.com:443#T', 'ss://' + encodeBase64('aes-128-gcm:p', true) + '@s.example.com:8388#S', 'unknown://x', '# 注释'].join('\n');
  const r = parseSubscription(encodeBase64(encodeBase64(list)));
  assert.equal(r.format, 'base64/base64/lines');
  assert.deepEqual(names(r), ['trojan:T', 'ss:S']);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0].reason, /不支持的链接协议/);
});

test('Surge 完整配置与 Surge / Loon / Quantumult X 行混排', () => {
  const r = parseSubscription([
    '[General]', 'loglevel = notify',
    '[Proxy]',
    'Surge-T = trojan, t.example.com, 443, password=pw, sni=t.example.com',
    'Loon-SS = Shadowsocks, s.example.com, 8388, aes-128-gcm, "p", obfs-name=http, obfs-host=bing.com',
    'shadowsocks=192.0.2.4:443, method=aes-128-gcm, password=pw, obfs=http, obfs-host=bing.com, fast-open=false, udp-relay=true, tag=QX-SS',
    'Loon-VLESS = VLESS, v.example.com, 443, "' + UUID + '", transport=ws, path=/ws, host=v.example.com, over-tls=true, sni=v.example.com',
    'vmess=v.example.com:443, method=chacha20-poly1305, password=' + UUID + ', obfs=wss, obfs-host=v.example.com, obfs-uri=/w, tag=QX-VMess',
    'Loon-VMess = vmess, m.example.com, 443, auto, "' + UUID + '", transport=ws, path=/m, over-tls=true',
    'trojan=t.example.com:443, password=pw, over-tls=true, tls-host=t.example.com, tls-verification=false, tag=QX-T',
    'DIRECT = direct',
    '[Proxy Group]', 'P = select, Surge-T',
  ].join('\n'));
  assert.equal(r.format, 'surge-profile');
  assert.deepEqual(names(r), ['trojan:Surge-T', 'ss:Loon-SS', 'ss:QX-SS', 'vless:Loon-VLESS', 'vmess:QX-VMess', 'vmess:Loon-VMess', 'trojan:QX-T']);
  assert.equal(r.nodes[3]['ws-opts'].path, '/ws');
  assert.equal(r.nodes[6]['skip-cert-verify'], true);
});

test('sing-box JSON（含 shadowtls 链式与新版 wireguard endpoint）', () => {
  const r = parseSubscription(JSON.stringify({
    outbounds: [
      { type: 'selector', tag: 'select', outbounds: ['a'] },
      { type: 'vless', tag: 'R', server: '198.51.100.99', server_port: 443, uuid: UUID, flow: 'xtls-rprx-vision', tls: { enabled: true, server_name: 'www.microsoft.com', utls: { enabled: true, fingerprint: 'chrome' }, reality: { enabled: true, public_key: 'PK', short_id: 'ab' } } },
      { type: 'shadowsocks', tag: 'SS-ST', method: '2022-blake3-aes-128-gcm', password: 'k', detour: 'st' },
      { type: 'shadowtls', tag: 'st', server: 'st.example.com', server_port: 443, version: 3, password: 'sp', tls: { enabled: true, server_name: 'www.apple.com' } },
      { type: 'hysteria2', tag: 'HY2', server: 'h.example.com', server_port: 443, server_ports: ['20000:30000'], password: 'hp', obfs: { type: 'salamander', password: 'o' }, tls: { enabled: true, server_name: 'h.example.com' } },
      { type: 'direct', tag: 'direct' },
    ],
    endpoints: [{ type: 'wireguard', tag: 'WG', address: ['10.0.0.2/32'], private_key: 'priv', peers: [{ address: 'wg.example.com', port: 51820, public_key: 'pub', reserved: [1, 2, 3] }] }],
  }));
  assert.equal(r.format, 'sing-box');
  assert.deepEqual(names(r), ['vless:R', 'ss:SS-ST', 'hysteria2:HY2', 'wireguard:WG']);
  assert.deepEqual(r.nodes[1]['plugin-opts'], { host: 'www.apple.com', password: 'sp', version: 3 });
  assert.deepEqual([r.nodes[1].server, r.nodes[1].port], ['st.example.com', 443]);
  assert.deepEqual([r.nodes[2].ports, r.nodes[2].obfs], ['20000-30000', 'salamander']);
});

test('带补位符的 Base64 订阅', () => {
  for (const list of ['trojan://pw@t.example.com:443#T', 'trojan://pw@t.example.com:443#TT', 'trojan://pw@t.example.com:443#TTT']) {
    const b64 = encodeBase64(list);
    const r = parseSubscription(b64 + '\n');
    assert.deepEqual([r.format, r.nodes.length], ['base64/lines', 1], b64);
  }
});

test('同一节点的各种写法解析结果一致', () => {
  const variants = {
    uri: 'trojan://pw@t.example.com:443?sni=cdn.example.com&allowInsecure=1#T',
    clash: 'proxies:\n  - {name: T, type: trojan, server: t.example.com, port: 443, password: pw, sni: cdn.example.com, skip-cert-verify: true}',
    surge: '[Proxy]\nT = trojan, t.example.com, 443, password=pw, sni=cdn.example.com, skip-cert-verify=true',
    loon: '[Proxy]\nT = trojan,t.example.com,443,"pw",tls-name=cdn.example.com,skip-cert-verify=true',
    quantumultX: '[server_local]\ntrojan = t.example.com:443, password=pw, over-tls=true, tls-host=cdn.example.com, tls-verification=false, tag=T',
  };
  const expected = { name: 'T', type: 'trojan', server: 't.example.com', port: 443, password: 'pw', sni: 'cdn.example.com', 'skip-cert-verify': true };
  for (const [k, text] of Object.entries(variants)) {
    const r = parseSubscription(text);
    assert.equal(r.errors.length, 0, k);
    const n = Object.fromEntries(Object.entries(r.nodes[0]).filter(([f]) => f !== 'udp'));
    assert.deepEqual(n, expected, k);
  }
  const quantumultXHttps = parseSubscription('http = h.example.com:443, username=u, password=p, over-tls=true, tag=H').nodes[0];
  assert.equal(quantumultXHttps.tls, true);
});

test('Hysteria2：Surge、Loon、Clash 写法（mport 端口跳跃、证书指纹、默认值字段去掉）', () => {
  const fp = '2b6c9b75b2ef903fbe66ee91d1801941dea0ddb5429505ae3bce65e2fb17ad45';
  const surge = parseSubscription('[Proxy]\nSG = hysteria2, h.example.com, 60000, password=pw, sni=a.example.com, udp-relay=true').nodes[0];
  assert.deepEqual([surge.type, surge.password, surge.sni], ['hysteria2', 'pw', 'a.example.com']);
  const loon = parseSubscription('SG|BGP=hysteria2,h.example.com,60000,password=pw,sni=a.example.com,udp=true,skip-cert-verify=true,tls-cert-sha256=' + fp + '\r\n').nodes[0];
  assert.deepEqual([loon.password, loon.fingerprint, loon['skip-cert-verify']], ['pw', fp, true]);
  const clash = parseSubscription('proxies:\n  - {name: A, type: hysteria2, server: h.example.com, port: 443, password: pw, mport: 60000-65530, skip-cert-verify: false, tls: true}').nodes[0];
  assert.equal(clash.ports, '60000-65530');
  assert.ok(!('mport' in clash) && !('skip-cert-verify' in clash) && !('tls' in clash));
});

test('AnyTLS：Surge 的键值写法与 Loon 的位置写法', () => {
  const surge = parseSubscription('[Proxy]\nA = anytls, a.example.com, 37098, password=pw, skip-cert-verify=true, tfo=true, sni=b.example.com').nodes[0];
  assert.deepEqual([surge.type, surge.password, surge.sni, surge['skip-cert-verify'], surge.tfo], ['anytls', 'pw', 'b.example.com', true, true]);
  const loon = parseSubscription('A=anytls,a.example.com,37098,pw,udp=true,sni=b.example.com,skip-cert-verify=true').nodes[0];
  assert.deepEqual([loon.type, loon.password, loon.sni, loon.udp], ['anytls', 'pw', 'b.example.com', true]);
});

test('流量与到期：响应头、信息条目名称与手动设置', () => {
  assert.deepEqual(infoFromNames(['剩余流量：99.49% 298.48GB', '距离下次重置剩余：28 天']), { remaining: Math.round(298.48 * G), resetDays: 28 });
  assert.equal(infoFromNames(['Traffic: 100 GB | 1000 GB']).total, 1000 * G);
  let t = trafficOf(null, ['剩余流量：188 GB', '套餐到期：长期有效'], null);
  assert.deepEqual([t.remaining, t.total, t.longTerm, t.guessed], [188 * G, 0, true, undefined]);
  t = trafficOf('upload=1; download=1073741823; total=10737418240; expire=1798000000', ['套餐到期：长期有效'], null);
  assert.deepEqual([t.used, t.total, t.remaining, t.expire, t.longTerm], [G, 10 * G, 9 * G, 1798000000, undefined]);
  t = trafficOf(null, ['香港 01'], null);
  assert.deepEqual([t.longTerm, t.guessed], [true, true]);
  t = trafficOf(null, ['剩余流量：100 GB'], { total: 200 * G, expire: 1800000000 });
  assert.deepEqual([t.total, t.used, t.expire], [200 * G, 100 * G, 1800000000]);
});

test('Surge 写法订阅的 [Panel]：读出流量与到期；手动总量与面板的剩余量算出已用量', () => {
  const profile = content => parseSubscription('[Proxy]\nHK = trojan, a.example.com, 443, password=p\n[Panel]\nInfo = title=示例订阅信息, content=' + content + ', style=info');
  const p = profile('上传流量：1GB\\n下载流量：9GB\\n剩余流量：190GB\\n套餐流量：200GB\\n到期时间：2027-01-21 13:57:52');
  let t = trafficOf(null, p.nodes.map(n => n.name).concat(p.infoLines), null);
  assert.deepEqual([t.used, t.total, t.remaining, t.expire], [10 * G, 200 * G, 190 * G, new Date(2027, 0, 21, 13, 57).getTime() / 1000]);
  t = trafficOf(null, profile('剩余流量：190GB').infoLines, { total: 300 * G });
  assert.deepEqual([t.total, t.used], [300 * G, 110 * G]);
});

test('信息文字：同一行的多项都读出', () => {
  assert.deepEqual(infoFromNames(['上传流量：1GB 下载流量：9GB 剩余流量：190GB']), { used: 10 * G, remaining: 190 * G });
  assert.deepEqual(infoFromNames(['Upload: 1 GB, Download: 9 GB, Total: 200 GB']), { used: 10 * G, total: 200 * G });
  assert.deepEqual(infoFromNames(['Download 9GB | Expire: 2027-01-01']), { used: 9 * G, expire: new Date(2027, 0, 1, 23, 59).getTime() / 1000 });
});

test('剩余量与总量成对出现时不误算为已用，响应头区分缺失与零值', () => {
  const names = ['剩余流量：10 GB / 100 GB，距离重置 3 天'];
  const fields = header => {
    const { used, total, remaining, resetDays } = trafficOf(header, names);
    return [used, total, remaining, resetDays];
  };
  assert.deepEqual(fields(null), [90 * G, 100 * G, 10 * G, 3]);
  assert.deepEqual(fields('total=' + 200 * G), [190 * G, 200 * G, 10 * G, 3]);
  assert.deepEqual(fields('upload=0; download=0'), [0, 100 * G, 100 * G, 3]);
  assert.equal(trafficOf('total=' + G, []).used, null);
});

test('[Panel]：只读订阅信息类面板', () => {
  const p = parseSubscription('[Proxy]\nHK = trojan, a.example.com, 443, password=p\n[Panel]\nNet = title=网速, content=Downloads: 3MB/s\nSubInfo = title=Example, content=剩余流量：190GB');
  assert.deepEqual(p.infoLines, ['剩余流量：190GB']);
});

test('流量合计：混合响应头、面板与手动设置，到期取最晚；有一个未知时各项为 0', () => {
  const header = trafficFromInfo('upload=' + G + '; download=' + 9 * G + '; total=' + 100 * G + '; expire=1800000000');
  const panel = trafficFromInfo(null, { remaining: 190 * G, total: 200 * G, expire: 1790000000 }, { total: 300 * G });
  assert.equal(totalUserinfo([header, panel]), 'upload=' + G + '; download=' + 119 * G + '; total=' + 400 * G + '; expire=1800000000');
  const longTerm = trafficFromInfo(null, { used: G, total: 10 * G, longTerm: true });
  assert.match(totalUserinfo([longTerm, header]), /; expire=1800000000$/, '长期有效的订阅不参与到期比较');
  assert.doesNotMatch(totalUserinfo([longTerm, longTerm]), /expire/, '都没有截止日期时不写到期');
  assert.equal(totalUserinfo([header, trafficFromInfo(null, null, { total: 50 * G, expire: 'never' })]), 'upload=0; download=0; total=0');
  assert.equal(totalUserinfo([]), 'upload=0; download=0; total=0');
});
