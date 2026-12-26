/**
 * 管理页本地预览：在 Node 中加载 dist/Aether.js，配上 Surge 替身环境与示例数据，
 * 在 http://localhost:5173 上提供本机入口（/aether/<密钥>/）与公网入口（开启后的 /aether/<随机标识>/）。
 * 只用于开发时查看页面，数据保存在内存中，重启即还原。
 *
 * 用法：node scripts/build.mjs --dev && node scripts/dev/server.mjs [端口]
 */
import fs from 'fs';
import http from 'http';
import path from 'path';
import vm from 'vm';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const createSurgeMock = require(path.join(root, 'tests/support/surge-mock.cjs'));
const PORT = Number(process.argv[2]) || 5173;
const ADMIN = 'DevAdminKey0123456789';
const HOST = 'aether.example.com';

const now = Math.floor(Date.now() / 1000);
const GB = 1073741824;
const userinfo = (used, total, days) => 'upload=' + Math.round(used * 0.1 * GB) + '; download=' + Math.round(used * 0.9 * GB) + '; total=' + total * GB + '; expire=' + (now + days * 86400);
const trojan = (name, host) => '  - {name: "' + name + '", type: trojan, server: ' + host + ', port: 443, password: pw, sni: ' + host + ', udp: true}';
const aurora = ['proxies:', trojan('剩余流量：812 GB', 'info.example.com'), trojan('套餐到期：2027-01-02', 'info.example.com')]
  .concat(['香港', '香港', '香港', '台湾', '日本', '日本', '新加坡', '美国', '美国', '英国', '德国', '韩国'].map((r, i) => trojan(r + ' IEPL 专线 ' + String(i + 1).padStart(2, '0'), 'n' + i + '.aurora.example.com')))
  .concat('  - {name: "日本 Hysteria2", type: hysteria2, server: hy.aurora.example.com, port: 443, password: pw, sni: hy.aurora.example.com}')
  .join('\n');
const nebulaLinks = ['HK 01', 'HK 02', 'JP 01', 'SG 01', 'US 01', 'US 02 x0.5']
  .map((n, i) => 'trojan://pw@' + 'neb' + i + '.example.net:443?sni=neb' + i + '.example.net#' + encodeURIComponent('Nebula ' + n))
  .concat(['ssr://' + Buffer.from('ssr.example.net:443:origin:aes-256-cfb:plain:' + Buffer.from('p').toString('base64') + '/?remarks=' + Buffer.from('Nebula Legacy SSR').toString('base64')).toString('base64')]);
const nebula = Buffer.from(nebulaLinks.join('\n')).toString('base64');
// Surge 写法的订阅：流量与到期在 [Panel] 中，节点专用解析在 [Host] 中（node1 与示例配置中用户自己的 [Host] 条目同键，会被跳过）
const orbit = ['[General]', 'encrypted-dns-server = https://dns1.doh.example.org/dns-query/u1, https://dns2.doh.example.org/dns-query/u1', '[Panel]',
  'Info = title=Orbit 订阅信息, content=上传流量：3GB\\n下载流量：27GB\\n剩余流量：170GB\\n套餐流量：200GB\\n到期时间：2027-03-01 12:00:00, style=info', '[Proxy]']
  .concat(['立陶宛 01', '希腊 01', '保加利亚 01'].map((n, i) => n + ' = trojan, node' + (i + 1) + '.node.example.net, 443, password=pw'))
  .concat('[Host]', [1, 2, 3].map(i => 'node' + i + '.node.example.net = u1.n' + i + '.dns.example.org'))
  .join('\n');

// 与常见配置一样，让主策略组包含所有代理（include-all-proxies），订阅节点才会出现在导出的配置中
const conf = fs.readFileSync(path.join(root, 'tests/fixtures/sample.conf'), 'utf8')
  .replace(/^(Proxies = select, .*)$/m, '$1, include-all-proxies=true');
// 构建产物变化后自动重新加载（保留内存中的数据），配合 node scripts/build.mjs --dev 使用
const DIST = path.join(root, 'dist/Aether.js');
let loadedAt = 0;
function load() {
  const m = fs.statSync(DIST).mtimeMs;
  if (m === loadedAt) return;
  globalThis.__AETHER_NO_MAIN = true;
  vm.runInThisContext(fs.readFileSync(DIST, 'utf8'));
  loadedAt = m;
}
load();
const A = globalThis.__AetherCore;
const env = createSurgeMock({
  sections: A.splitSections(conf),
  argument: 'host=' + HOST + '&port=8443&admin=' + ADMIN + '&module=1',
  resources: {
    'https://aurora.example.com/sub': { headers: { 'Subscription-Userinfo': userinfo(812, 1000, 21) }, body: aurora },
    'https://nebula.example.net/api/sub': { headers: { 'Subscription-Userinfo': userinfo(64, 200, 5) }, body: nebula },
    'https://orbit.example.org/surge': orbit,
    'https://lumen.example.org/link': 'proxies:\n' + trojan('Lumen 东京', 'l1.example.org') + '\n' + trojan('Lumen 洛杉矶', 'l2.example.org'),
  },
  // 模拟「包含所有代理策略」：订阅写入的节点出现在 Proxies 组中
  groups: e => ({
    Proxies: [{ name: 'HK', isGroup: true }, { name: 'US', isGroup: true }, { name: 'Name, with comma' }]
      .concat(String(e.sections.Proxy).split('\n').filter(l => /(Aurora|Nebula|LM) \| /.test(l.split(' = ')[0])).map(l => ({ name: l.split(' = ')[0] }))),
    HK: [{ name: 'TROJAN-I' }], US: [{ name: 'VMESS-H' }], LB: [{ name: 'TROJAN-I' }, { name: 'VMESS-H' }], SMART: [{ name: 'TROJAN-I' }, { name: 'VMESS-H' }],
    Manual: [{ name: 'HTTP-A' }, { name: 'TROJAN-I' }, { name: 'VMESS-H' }], OnlyBad: [{ name: 'TROJAN-I' }],
    Final: [{ name: 'Proxies', isGroup: true }, { name: 'DIRECT' }], Airport: [],
  }),
  echo: s => { if (/出错|Error/.test(s)) console.error(s); },
});

let queue = Promise.resolve();
const serial = fn => (queue = queue.then(fn, fn));
const call = (url, opt) => serial(() => { load(); return env.request(url, opt); });
const ADM = 'http://aether.surge/aether/' + ADMIN + '/';
const action = body => call(ADM + 'api/action', { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', Origin: 'http://aether.surge' } });

async function seed() {
  for (const [name, url, extra] of [
    ['Aurora', 'https://aurora.example.com/sub', { website: 'https://aurora.example.com/' }],
    ['Nebula', 'https://nebula.example.net/api/sub', { autoUpdate: false, uaPreset: 'v2rayn' }],
    ['Lumen', 'https://lumen.example.org/link', { tagMode: 'custom', tag: 'LM', manualTotal: '100', autoUpdate: '30 7,19 * * *' }],
    ['Orbit', 'https://orbit.example.org/surge', {}],
  ]) await action(Object.assign({ do: 'sub-add', name, url }, extra));
  const subs = JSON.parse(env.store['aether.subs']);
  await action({ do: 'op-add', scope: 's.' + subs[0].id, type: 'rename.delete', form: { patterns: ' IEPL 专线' } });
  await action({ do: 'op-add', scope: 'g', type: 'rename.flag', form: { mode: 'add' } });
  await action({ do: 'op-add', scope: 'g', type: 'sort.region', form: { regions: 'HK, TW, JP, SG, US' } });
  await serial(() => env.asCron());
  env.resources['https://lumen.example.org/link'] = { status: 503, body: '' };
  await action({ do: 'sub-update', id: subs[2].id });
  const token = JSON.parse(env.store['aether.settings']).token;
  await call('http://' + HOST + ':8443/aether/' + token + '/surge/Aether.conf', { headers: { 'User-Agent': 'Surge iOS/3456' } });
  await call('http://' + HOST + ':8443/aether/' + token + '/clash/Aether.yaml', { headers: { 'User-Agent': 'clash-verge/v2.4.2' } });
  await call('http://' + HOST + ':8443/aether/' + token + '/quantumult-x/Aether.conf', { headers: { 'User-Agent': 'Quantumult%20X/1.9.0 (iPhone16,1; iOS 18.0)' } });
  await action({ do: 'public-admin', enabled: true });
}

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', async () => {
    if (req.url === '/' || req.url === '') { res.writeHead(302, { Location: '/aether/' + ADMIN + '/' }); return res.end(); }
    const isPublic = !req.url.startsWith('/aether/' + ADMIN);
    const base = isPublic ? 'http://' + HOST + ':8443' : 'http://aether.surge';
    // 公网入口模拟经反向代理到达（带 X-Real-IP）；本机入口模拟本机浏览器直接经 Surge 访问，不带转发头
    const headers = Object.assign({}, req.headers, { 'User-Agent': req.headers['user-agent'], host: isPublic ? HOST + ':8443' : 'aether.surge' }, isPublic ? { 'x-real-ip': '127.0.0.1' } : {});
    if (headers.origin === 'http://localhost:' + PORT) headers.origin = isPublic ? 'https://' + HOST + ':8443' : 'http://aether.surge';
    const done = await call(base + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined });
    const r = done && done.response;
    if (!r) { res.writeHead(404); return res.end('未由 Aether 应答'); }
    const h = Object.assign({}, r.headers);
    if (h.Location && h.Location.startsWith('http')) h.Location = h.Location.replace(/^https?:\/\/[^/]+/, '');
    if (h['Strict-Transport-Security']) delete h['Strict-Transport-Security'];
    res.writeHead(r.status, h);
    res.end(r.body || '');
  });
});

await seed();
server.listen(PORT, () => console.log('Aether 管理页预览：http://localhost:' + PORT + '/  （公网入口：/aether/' + JSON.parse(env.store['aether.settings']).publicAdmin.slug + '/，密钥 ' + ADMIN + '）'));
