/* 配置转换测试：加载构建产物 dist/Aether.js，在 JavaScriptCore 与 Node 下均可运行。
 *   jsc：/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/run.cjs（在仓库根目录执行；加参数 -- dump 时打印样例输出）
 *   node：node tests/run.cjs [输出目录]（写出样例输出）
 * 样例输出为各客户端的 sample.<id>.<扩展名>（如 sample.surge.conf、sample.clash.yaml），以及把规则集逐行展开为顶层规则的
 * sample.clash.strict.yaml；两份 Clash 配置供 CI 用 mihomo -t 校验。Surge 样例为发布时的 REQUIREMENT 写法，其他客户端的样例按最新版本渲染。
 */
(function () {
  const isNode = typeof process !== 'undefined' && !!(process.versions && process.versions.node);
  globalThis.__AETHER_NO_MAIN = true;
  let A, readText, writeText, outDir = null;
  if (isNode) {
    const fs = require('fs'), path = require('path'), vm = require('vm');
    const root = path.join(__dirname, '..');
    readText = p => fs.readFileSync(path.join(root, p), 'utf8');
    vm.runInThisContext(readText('dist/Aether.js'));
    A = globalThis.__AetherCore;
    outDir = process.argv[2] || null;
    writeText = (name, t) => { if (outDir) { fs.mkdirSync(outDir, { recursive: true }); fs.writeFileSync(path.join(outDir, name), t); } };
  } else {
    load('dist/Aether.js');
    A = globalThis.__AetherCore;
    readText = p => readFile(p);
    // jsc 不能写文件：带参数 dump 运行时把样例输出打印出来，由外部按 @@FILE 标记拆分
    const dump = Array.isArray(globalThis.arguments) && globalThis.arguments[0] === 'dump';
    writeText = dump ? (name, t) => print('@@FILE ' + name + '\n' + t + '\n@@END') : () => {};
  }
  const log = typeof print === 'function' && !isNode ? print : console.log;
  let pass = 0, fail = 0;
  const ok = (cond, msg) => { if (cond) pass++; else { fail++; log('✗ ' + msg); } };
  const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg + '\n    期望 ' + JSON.stringify(b) + '\n    实际 ' + JSON.stringify(a));
  const has = (text, s, msg) => ok(text.indexOf(s) >= 0, msg + '（应包含：' + s + '）');
  const lacks = (text, s, msg) => ok(text.indexOf(s) < 0, msg + '（不应包含：' + s + '）');

  // SS-2022：按加密方式校验密钥长度（多段密钥逐段校验）
  {
    const clashOf = line => A.nodeToClash(A.surgeProxyToNode(A.parseProxyLine(line)).node);
    const bad = clashOf('S = ss, 198.51.100.11, 1, encrypt-method=2022-blake3-aes-256-gcm, password=AAECAwQFBgcICQoLDA0ODw==');
    ok(bad.skip && /32 字节/.test(bad.skip), 'SS-2022 密钥长度不对时跳过');
    const good = clashOf('S = ss, 198.51.100.11, 1, encrypt-method=2022-blake3-aes-128-gcm, password=AAECAwQFBgcICQoLDA0ODw==:AAECAwQFBgcICQoLDA0ODw==');
    ok(!good.skip && good.out && good.out.cipher === '2022-blake3-aes-128-gcm', 'SS-2022 多段密钥合法时保留');
  }

  // 地区识别：名称来自运行环境的 Intl，Apple 与 Node 的 ICU 写法不同（如 CN 为「中国大陆」与「中国」），在 jsc 下运行才能发现
  {
    const region = s => { const r = A.detectRegion(s); return r ? r.code + ' ' + r.label : null; };
    eq(['中国 01', 'China 01', '中國 01', '中国移动', '香港 01', 'Hong Kong 01', '澳門 01', 'Macau 01', '日本 01', 'TaiwanHinet', 'Lithuania 01'].map(region),
      ['CN 中国', 'CN 中国', 'CN 中国', 'CN 中国', 'HK 香港', 'HK 香港', 'MO 澳门', 'MO 澳门', 'JP 日本', 'TW 台湾', 'LT 立陶宛'], '地区识别与显示名称');
    eq(['英属印度洋领地', 'Chagos Archipelago', 'British Indian Ocean Territory', '獅子山', 'South Georgia & South Sandwich Islands'].map(s => A.detectRegion(s)?.code),
      ['IO', 'IO', 'IO', 'SL', 'GS'], '不同 ICU 版本的地区名称与简称');
  }

  // ── 完整生成 ──
  const conf = readText('tests/fixtures/sample.conf');
  const sections = A.splitSections(conf);
  // 订阅写入的节点：本机 Surge 6.12 写入时不带 TLS 指纹与 ECH，保存的节点对象带有这两项
  const ECH = 'AET+DQBAAQAgACAHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwAEAAEAAQARY292ZXIuZXhhbXBsZS5jb20AAA==';
  const SUB_NODE = { name: 'Sub-ECH', type: 'trojan', server: 'ech.example.com', port: 443, password: 'epw', sni: 'ech.example.com', 'client-fingerprint': 'chrome', 'ech-opts': { enable: true, config: ECH } };
  const withSub = s => Object.assign(s, {
    Proxy: s.Proxy + '\nSub-ECH = trojan, ech.example.com, 443, password=epw, sni=ech.example.com',
    'Proxy Group': s['Proxy Group'].replace(', Chain-O\n', ', Chain-O, Sub-ECH\n'),
  });
  withSub(sections);
  const ext = [
    '[General]', 'x = 1', '[Proxy]',
    'Traffic: 1 GB | 100 GB = trojan, x.example.com, 443, password=a',
    '🇭🇰 香港 01 = trojan, hk1.example.com, 443, password=a, sni=hk.example.com',
    '🇭🇰 香港 02 = vmess, hk2.example.com, 443, username=99999999-2222-3333-4444-555555555555, vmess-aead=true',
    '🇺🇸 美国 01 = trojan, us1.example.com, 443, password=b',
    '[Proxy Group]', 'G = select, X',
  ].join('\n');
  const AP = ['AP | 🇭🇰 香港 01', 'AP | 🇭🇰 香港 02', 'AP | 🇺🇸 美国 01'];
  const R = names => names.map(n => ({ name: n, isGroup: false }));
  const resolved = {
    Airport: R(AP),
    Proxies: [{ name: 'HK', isGroup: true }, { name: 'US', isGroup: true }].concat(R(['Name, with comma']), R(AP)),
    HK: R(AP.slice(0, 2)), US: R(AP.slice(2)),
    LB: R(['TROJAN-I', 'VMESS-H']),
    SMART: R(['TROJAN-I', 'VMESS-H']),
    Manual: R(['HTTP-A', 'HTTPS-B', 'SOCKS-C', 'SOCKS-TLS-D', 'SS-E', 'SS-F', 'SS-BAD', 'SNELL-G', 'SNELL-V2', 'VMESS-H', 'VMESS-OLD', 'VLESS-R', 'VLESS-G', 'TROJAN-I', 'TUIC-J', 'TUIC5-K', 'HY2-L', 'ANY-M', 'TT-N', 'H2C', 'EXT', 'WG', 'Chain-O', 'Sub-ECH']),
    OnlyBad: R(['EXT', 'H2C']),
    Final: [{ name: 'Proxies', isGroup: true }].concat(R(['DIRECT'])),
  };
  const rulesets = {
    'https://rules.example.com/stream.list': { text: ['# stream', 'DOMAIN-SUFFIX,netflix.com', 'DOMAIN,api.netflix.com', 'DOMAIN-KEYWORD,nflx', 'IP-CIDR,23.246.0.0/18,no-resolve', 'IP-CIDR,45.57.0.0/17', 'USER-AGENT,Netflix*', 'PROCESS-NAME,Netflix', 'IP-CIDR6,2a00:86c0::/32,no-resolve', 'RULE-SET,https://rules.example.com/nested.list'].join('\n') },
    'https://rules.example.com/nested.list': { text: 'DOMAIN-SUFFIX,nested.example.com' },
    'https://rules.example.com/ai.list': { text: 'DOMAIN-SUFFIX,openai.com\nIP-CIDR,192.0.2.0/24' },
    'https://rules.example.com/ads.txt': { text: '# ads\n.ads.example.com\ntracker.example.com' },
  };
  const input = { sections, resolvedGroups: resolved, externalLists: { Airport: { text: ext } }, rulesets };
  const res = A.generate(input, { nodeOverrides: new Map([['Sub-ECH', SUB_NODE]]) });
  const surgeText = res.outputs.surge.text, clashText = A.renderFor(res.outputs.clash.text, Infinity);
  A.TARGETS.filter(t => !t.aux).forEach(t => writeText('sample.' + t.id + '.' + t.file.split('.').pop(), A.renderFor(res.outputs[t.id].text, Infinity)));

  // 分级特性：Surge 托管配置中订阅节点的新写法用行首形式（不认识 REQUIREMENT 的旧版本整行当注释），旧写法用行尾形式
  {
    const sub = surgeText.split('\n').filter(l => l.includes('Sub-ECH = '));
    eq(sub, ['#!REQUIREMENT CORE_VERSION>=6013000 Sub-ECH = trojan, ech.example.com, 443, password=epw, sni=ech.example.com, client-fingerprint=chromium-155, ech-config=' + ECH,
      'Sub-ECH = trojan, ech.example.com, 443, password=epw, sni=ech.example.com //!REQUIREMENT CORE_VERSION<6013000'], 'Surge：订阅节点按版本写成新旧两行');
  }

  // Shadowrocket 的 [Proxy] 只认一部分 Surge 参数名（按 Shadowrocket 2.2.93 实测）
  {
    const shadowrocketProxy = A.splitSections(res.outputs.shadowrocket.text)['Proxy'];
    has(shadowrocketProxy, 'VLESS-R = vless, 198.51.100.99, 443, username=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee, flow=xtls-rprx-vision-udp443, sni=www.microsoft.com, tls=true, pbk=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8, sid=0123abcd', 'Shadowrocket：REALITY 写 tls、pbk、sid');
    has(shadowrocketProxy, 'TUIC5-K = tuic, 198.51.100.3, 443, password=tpw5, sni=off, user=12345678-1234-1234-1234-123456789012', 'Shadowrocket：TUIC 类型写 tuic，UUID 写 user');
    has(shadowrocketProxy, 'obfs=salamander, obfs-password=salt', 'Shadowrocket：Hysteria2 混淆写 obfs、obfs-password');
    lacks(shadowrocketProxy, 'port-hopping', 'Shadowrocket：端口跳跃无法表示，不写');
    has(shadowrocketProxy, 'Chain-O = trojan, c.example.com, 443, password=cpw, chain=HTTP-A', 'Shadowrocket：前置代理写 chain');
    has(shadowrocketProxy, 'HTTP-A = http, 192.0.2.4, 8080, user, pass', 'Shadowrocket：HTTP 代理的用户名与密码写成位置参数');
    has(shadowrocketProxy, 'obfs=grpc, obfsParam=svc', 'Shadowrocket：gRPC 写 obfs=grpc 与 obfsParam');
  }

  // iPhone 配置
  const surgeSections = A.splitSections(surgeText);
  ['http-listen', 'socks5-listen', 'http-api', 'bypass-tun', 'replica', 'loglevel', 'doh-server'].forEach(k => lacks(surgeSections['General'], k + ' =', 'iPhone [General] 不导出 ' + k));
  lacks(surgeSections['Proxy'], 'Traffic: 1 GB', '信息节点被筛选掉');
  lacks(surgeSections['Proxy'], 'Unused =', '没人引用的节点不导出');
  lacks(surgeSections['Proxy'], 'EXT =', 'external 不导出');
  lacks(surgeSections['Proxy'], 'WG =', 'wireguard 默认不导出');
  ok(!/policy-path|include-other-group|policy-regex-filter|external-policy/.test(surgeSections['Proxy Group']), '策略组展平后不含引入参数');
  lacks(surgeSections['Proxy Group'], 'Airport =', '没人引用的隐藏来源组不导出');
  has(surgeSections['Proxy Group'], 'Proxies = select, HK, US, "Name, with comma", "AP | 🇭🇰 香港 01"', '策略组成员按 Surge 解析结果展开');
  lacks(surgeSections['Proxy'], 'H2C =', 'h2-connect 不导出给 iPhone');
  lacks(surgeSections['Proxy'], 'TT-N =', 'trust-tunnel 不导出给 iPhone');
  has(surgeSections['Proxy Group'], 'OnlyBad = select, REJECT', '成员全被去掉的策略组写 REJECT');
  ok(res.model.report.nodes.some(n => n.item === 'H2C' && n.target === 'surge'), '报告记录 Surge iOS 不支持而跳过的节点');
  // 兜底展开：去掉 Surge 的解析结果后，靠 include-other-group + 正则也能得到同样的成员
  {
    const rg = JSON.parse(JSON.stringify(resolved));
    delete rg.HK; delete rg.US; delete rg.Proxies;
    const r2 = A.generate(Object.assign({}, input, { resolvedGroups: rg }), {});
    const s2 = A.splitSections(r2.outputs.surge.text)['Proxy Group'];
    has(s2, 'HK = url-test, "AP | 🇭🇰 香港 01", "AP | 🇭🇰 香港 02"', '兜底展开：正则只取香港节点');
    has(s2, 'US = fallback, "AP | 🇺🇸 美国 01"', '兜底展开：正则只取美国节点');
    has(s2, 'Proxies = select, HK, US, "Name, with comma", "AP | 🇭🇰 香港 01", "AP | 🇭🇰 香港 02", "AP | 🇺🇸 美国 01"', '兜底展开：显式成员在前，引入成员在后');
  }
  has(surgeSections['Proxy Group'], 'Net = subnet, default = Proxies', 'subnet 策略组原样保留');
  lacks(surgeText, 'ca-p12', '不带 MITM 证书');
  lacks(surgeText, 'ca-passphrase', '不带证书密码');
  lacks(surgeText, '/Users/someone/local.list', '本地规则集被去掉');
  lacks(surgeSections['Host'], 'corp.example.com', '指向内网 DNS 的 [Host] 去掉');
  has(surgeSections['Host'], 'taobao.com = server:223.6.6.6', '保留公共 DNS 映射');
  lacks(surgeText, 'local-s', '本地脚本去掉');
  ok(!surgeSections['DHCP'] && !surgeSections['WireGuard office'], '不导出 [DHCP] 与 [WireGuard]');

  // Clash 配置
  const Y = {};
  clashText.split('\n').forEach(l => { const m = /^  - (\{.*\})$/.exec(l); if (m) { const o = JSON.parse(m[1]); if (o.name) Y[o.name] = o; } });
  eq([Y['SOCKS-C'].udp, Y['SOCKS-TLS-D'].tls, Y['SOCKS-TLS-D'].udp], [true, true, false], 'socks5 的 UDP 跟随 udp-relay');
  eq([Y['SS-E'].plugin, Y['SS-E']['plugin-opts'], Y['SS-E'].udp], ['obfs', { mode: 'http', host: 'bing.com' }, true], 'ss + obfs');
  eq([Y['SS-F'].plugin, Y['SS-F']['plugin-opts'], Y['SS-F'].password, Y['SS-F'].udp], ['shadow-tls', { host: 'www.apple.com', password: 'stpw', version: 3 }, 'AAECAwQFBgcICQoLDA0ODw==', false], 'ss + shadow-tls');
  ok(!Y['SS-BAD'], 'mihomo 不支持的加密方式被跳过');
  eq([Y['SNELL-G'].version, Y['SNELL-G'].udp, Y['SNELL-G'].reuse, Y['SNELL-G']['obfs-opts']], [4, true, true, { mode: 'http', host: 'bing.com' }], 'snell v4');
  eq([Y['SNELL-V2'].version, Y['SNELL-V2'].udp], [2, false], 'snell v2 不开 UDP，显式写 version');
  eq([Y['VMESS-H'].alterId, Y['VMESS-H'].cipher, Y['VMESS-H'].servername, Y['VMESS-H'].network, Y['VMESS-H']['ws-opts']], [0, 'chacha20-poly1305', 'v.example.com', 'ws', { path: '/ws', headers: { Host: 'v.example.com', 'X-A': '1' } }], 'vmess + ws');
  eq([Y['VMESS-OLD'].alterId, Y['VMESS-OLD'].udp], [1, true], 'vmess 无 aead 时 alterId 1');
  eq([Y['VLESS-R'].flow, Y['VLESS-R']['reality-opts'], Y['VLESS-R']['client-fingerprint'], Y['VLESS-R'].servername, Y['VLESS-R'].tls], ['xtls-rprx-vision', { 'public-key': 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8', 'short-id': '0123abcd' }, 'ios', 'www.microsoft.com', true], 'vless reality');
  eq([Y['VLESS-G'].network, Y['VLESS-G']['grpc-opts']], ['grpc', { 'grpc-service-name': 'svc' }], 'vless grpc');
  eq([Y['TROJAN-I'].udp, Y['TROJAN-I'].tfo, Y['TROJAN-I']['ip-version'], Y['TROJAN-I'].sni], [true, true, 'ipv4-prefer', 't.example.com'], 'trojan 通用参数');
  eq([Y['TUIC5-K'].uuid, Y['TUIC5-K']['disable-sni'], Y['TUIC5-K'].sni], ['12345678-1234-1234-1234-123456789012', true, undefined], 'tuic v5 sni=off');
  eq([Y['HY2-L'].ports, Y['HY2-L']['hop-interval'], Y['HY2-L'].obfs, Y['HY2-L'].down], ['1234,5000-6000', 30, 'salamander', undefined], 'hysteria2');
  eq([Y['ANY-M']['disable-reuse'], Y['ANY-M'].udp], [true, true], 'anytls');
  eq([Y['TT-N'].type, Y['TT-N'].quic, Y['TT-N'].udp], ['trusttunnel', true, false], 'trust-tunnel');
  ok(!Y['H2C'] && !Y['EXT'] && !Y['WG'], '不支持的类型被跳过');
  eq(Y['Chain-O']['dialer-proxy'], 'HTTP-A', 'underlying-proxy → dialer-proxy');
  ok(Y['Name， with comma'] && !Y['Name, with comma'], '名称中的逗号换成全角');
  eq(Y['Proxies'].proxies, ['HK', 'US', 'Name， with comma'].concat(AP), 'Proxies 成员按 Surge 顺序，去掉不可用项');
  eq([Y['HK'].type, Y['HK'].interval, Y['HK'].tolerance, Y['HK'].timeout, Y['HK'].url], ['url-test', 300, 50, 4000, 'http://www.gstatic.com/generate_204'], 'url-test 参数');
  eq([Y['SMART'].type, Y['SMART'].proxies], ['url-test', ['TROJAN-I', 'VMESS-H']], 'smart → url-test');
  eq([Y['Net'].type, Y['Net'].proxies], ['select', ['Proxies', 'DIRECT', 'HK']], 'subnet → select');
  eq(Y['OnlyBad'].proxies, ['REJECT'], '空策略组写 REJECT');
  ok(!Y['Airport'], '隐藏来源组不导出');
  const rules = clashText.split('\n').filter(l => /^  - "/.test(l)).map(l => JSON.parse(l.slice(4)));
  const hasRule = (r, msg) => ok(rules.includes(r), msg + '（缺少规则：' + r + '）');
  hasRule('DOMAIN-SUFFIX,xn--fiq228c.cn,DIRECT', '中文域名转 punycode');
  hasRule('IP-CIDR,10.0.0.0/8,DIRECT,no-resolve', 'no-resolve 放在最后');
  hasRule('IP-CIDR,1.1.1.1/32,Proxies', '裸 IP 补 /32');
  hasRule('IP-ASN,13335,Proxies,no-resolve', 'IP-ASN 去掉 AS');
  hasRule('DST-PORT,50000-65535,DIRECT', 'DEST-PORT >=');
  hasRule('AND,((NETWORK,udp),(DST-PORT,443)),REJECT', '逻辑规则 AND');
  hasRule('OR,((DOMAIN,a.example.com)),LB', 'OR 去掉不支持的分支');
  ok(!rules.some(r => /USER-AGENT|URL-REGEX|PROCESS-NAME|STUN|DEVICE|SYSTEM|local\.list/.test(r)), '不支持的规则被丢弃');
  hasRule('DOMAIN,comma.example.com,Name， with comma', '规则中的策略名同步改写');
  ok(rules.some(r => /^AND,\(\(OR,\(\(RULE-SET,stream-domain\),\(RULE-SET,stream-classical\),\(RULE-SET,stream-ipcidr-no-resolve,no-resolve\),\(RULE-SET,stream-ipcidr\)\)\),\(NETWORK,tcp\)\),US$/.test(r)), '逻辑规则里的规则集展开');
  hasRule('RULE-SET,stream-domain,Net', '同一规则集复用');
  hasRule('RULE-SET,stream-ipcidr-no-resolve,Net,no-resolve', '规则集里带 no-resolve 的 IP 单独成组');
  hasRule('RULE-SET,stream-ipcidr,Net', '规则集里不带 no-resolve 的 IP');
  hasRule('RULE-SET,ai-ipcidr,US,no-resolve', '引用处带 no-resolve 时规则集的引用带上 no-resolve');
  hasRule('RULE-SET,ads,REJECT', 'DOMAIN-SET');
  hasRule('MATCH,Final', 'FINAL → MATCH');
  eq(rules[rules.length - 1], 'NETWORK,udp,REJECT', 'MATCH 之后追加 UDP 拒绝');
  {
    const direct = A.generate({ sections: A.splitSections(conf.replace('[General]\n', '[General]\nudp-policy-not-supported-behaviour = DIRECT\n')), resolvedGroups: resolved, externalLists: { Airport: { text: ext } }, rulesets }).outputs.clash.text;
    lacks(direct, '"NETWORK,udp,REJECT"', 'udp-policy-not-supported-behaviour = DIRECT 时不追加 UDP 拒绝');
  }
  has(clashText, '"+.netflix.com"', '规则集 DOMAIN-SUFFIX → +.');
  has(clashText, '"+.nested.example.com"', '嵌套规则集展开');
  has(clashText, '"DOMAIN-KEYWORD,nflx"', 'classical 规则集');
  has(clashText, '"+.ads.example.com"', 'DOMAIN-SET .x → +.x');
  lacks(clashText, 'Netflix*', '规则集里的 USER-AGENT 被丢弃');
  has(clashText, '"+.inline.example.com"', '内联规则集');
  has(clashText, '"https://dns.example.com/dns-query#h3=true"', 'h3:// DNS 转换');
  has(clashText, '"taobao.com":"223.6.6.6"', 'nameserver-policy');
  lacks(clashText, '192.168.1.1', 'Clash 配置不带内网 DNS');
  has(clashText, '"+.dev":"203.0.113.89"', 'hosts 通配');
  has(clashText, '"foo.example.com":"bar.example.com"', 'hosts 别名');
  has(clashText, '"+.srv.nintendo.net"', 'always-real-ip → fake-ip-filter');
  lacks(clashText, 'excluded.example.com', 'always-real-ip 的排除项不进 fake-ip-filter');

  // 自检：OnlyBad 被规则引用且为空 → 不通过
  ok(!res.check.ok && res.check.reasons.some(x => /OnlyBad/.test(x)), '自检拦住被规则引用的空策略组');
  // 去掉这条规则后自检通过
  const sections2 = withSub(A.splitSections(conf.replace('DOMAIN,bad.example.com,OnlyBad\n', '')));
  const res2 = A.generate({ sections: sections2, resolvedGroups: resolved, externalLists: { Airport: { text: ext } }, rulesets });
  ok(res2.check.ok, '自检通过：' + JSON.stringify(res2.check.reasons));
  // 节点数骤降
  const res3 = A.generate({ sections: sections2, resolvedGroups: resolved, externalLists: { Airport: { text: ext } }, rulesets }, { prev: { byTarget: { surge: { nodes: 1000 } } } });
  ok(!res3.check.ok && res3.check.reasons.some(x => /降至/.test(x)), '自检拦住节点数骤降');
  // 成员找不到定义
  const res4 = A.generate({ sections: sections2, resolvedGroups: Object.assign({}, resolved, { HK: R(['AP | 不存在的节点']) }), externalLists: { Airport: { text: ext } }, rulesets });
  ok(!res4.check.ok && res4.check.reasons.some(x => /缺少定义/.test(x)), '自检拦住找不到定义的成员');

  // 规则集转换：样例中的规则集（含内联规则集与 LAN）按 /rules/<格式>/ 的每种格式转换，逐行按该格式读回
  {
    const srcs = Object.keys(rulesets).map(u => ({ name: u, text: rulesets[u].text, domainSet: /\.txt$/.test(u) }))
      .concat({ name: 'MyInline', text: sections['Ruleset MyInline'], domainSet: false }, { name: 'LAN', text: A.LAN_RULESET, domainSet: false });
    const resolve = u => rulesets[u] ? rulesets[u].text : null;
    A.RULESET_FORMATS.forEach(fmt => {
      const bad = [];
      let rows = 0;
      srcs.forEach(src => {
        const conv = A.convertRuleset(fmt, src, { resolve, policy: 'Proxies' });
        // Surfboard 与 Shadowrocket 原样使用 DOMAIN-SET，每行一个域名
        const domainList = src.domainSet && /^(surfboard|shadowrocket)$/.test(fmt);
        conv.lines.forEach(l => { rows++; const e = A.rulesetRowError(fmt, l, domainList); if (e) bad.push(src.name + '：' + l + '（' + e + '）'); });
      });
      ok(rows > 0 && !bad.length, '规则集转换为 ' + fmt + ' 后逐行可读回：' + bad.slice(0, 3).join('；'));
    });
  }

  // 报告不含敏感信息
  const rep = JSON.stringify(res.model.report);
  ok(res.model.report.rules.some(x => x.target === 'clash' && /^RULE-SET,https:\/\/rules\.example\.com\/…/.test(x.item)), '内容不可用的带密钥规则集写进报告');
  lacks(rep, 'SECRET', '报告不含订阅密钥');
  lacks(rep, 'sspw', '报告不含节点密码');

  // CI 额外校验：把规则集里每一行当作顶层规则
  if (outDir || (Array.isArray(globalThis.arguments) && globalThis.arguments[0] === 'dump')) {
    const strict = [];
    let inPayload = false, beh = null;
    clashText.split('\n').forEach(l => {
      if (/^    behavior: /.test(l)) beh = l.split(': ')[1];
      if (/^    payload:/.test(l)) { inPayload = true; return; }
      if (inPayload && /^      - /.test(l)) {
        const v = JSON.parse(l.slice(8));
        if (beh === 'domain') strict.push(v.startsWith('+.') ? 'DOMAIN-SUFFIX,' + v.slice(2) + ',REJECT' : 'DOMAIN,' + v + ',REJECT');
        else if (beh === 'ipcidr') strict.push((v.includes(':') ? 'IP-CIDR6,' : 'IP-CIDR,') + v + ',REJECT,no-resolve');
        else strict.push(v.replace(/(,no-resolve)?$/, ',REJECT$1'));
        return;
      }
      if (!/^      - /.test(l)) inPayload = false;
    });
    const strictYaml = clashText.replace(/\nrule-providers:[\s\S]*?\nrules:\n/, '\nrules:\n').replace(/^  - "RULE-SET,.*$/mg, '').replace(/^  - "AND,\(\(OR,\(\(RULE-SET.*$/mg, '').replace(/\nrules:\n/, '\nrules:\n' + strict.map(r => '  - ' + JSON.stringify(r)).join('\n') + '\n');
    writeText('sample.clash.strict.yaml', strictYaml);
  }

  log((fail ? '❌ ' : '✅ ') + pass + ' 项通过，' + fail + ' 项失败');
  if (fail) {
    if (isNode) process.exit(1);
    throw new Error('配置转换测试未通过');
  }
})();
