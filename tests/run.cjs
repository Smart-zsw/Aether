/* 配置转换测试：加载构建产物 dist/Aether.js，在 JavaScriptCore 与 Node 下均可运行。
 *   jsc：/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/run.cjs（在仓库根目录执行；加参数 -- dump 时打印样例输出）
 *   node：node tests/run.cjs [输出目录]（写出样例输出，供 mihomo -t 校验）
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
    const ctx = { minCore: () => {} };
    const bad = A.proxyToMihomo(A.parseProxyLine('S = ss, 1.1.1.1, 1, encrypt-method=2022-blake3-aes-256-gcm, password=AAECAwQFBgcICQoLDA0ODw=='), ctx);
    ok(bad.skip && /32 字节/.test(bad.skip), 'SS-2022 密钥长度不对时跳过');
    const good = A.proxyToMihomo(A.parseProxyLine('S = ss, 1.1.1.1, 1, encrypt-method=2022-blake3-aes-128-gcm, password=AAECAwQFBgcICQoLDA0ODw==:AAECAwQFBgcICQoLDA0ODw=='), ctx);
    ok(!good.skip && good.obj && good.obj.cipher === '2022-blake3-aes-128-gcm', 'SS-2022 多段密钥合法时保留');
  }

  // ── 完整生成 ──
  const conf = readText('tests/fixtures/sample.conf');
  const sections = A.splitSections(conf);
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
    Manual: R(['HTTP-A', 'HTTPS-B', 'SOCKS-C', 'SOCKS-TLS-D', 'SS-E', 'SS-F', 'SS-BAD', 'SNELL-G', 'SNELL-V2', 'VMESS-H', 'VMESS-OLD', 'VLESS-R', 'VLESS-G', 'TROJAN-I', 'TUIC-J', 'TUIC5-K', 'HY2-L', 'ANY-M', 'TT-N', 'H2C', 'EXT', 'WG', 'Chain-O']),
    OnlyBad: R(['EXT', 'H2C']),
    Final: [{ name: 'Proxies', isGroup: true }].concat(R(['DIRECT'])),
  };
  const rulesets = {
    'https://rules.example.com/stream.list': { text: ['# stream', 'DOMAIN-SUFFIX,netflix.com', 'DOMAIN,api.netflix.com', 'DOMAIN-KEYWORD,nflx', 'IP-CIDR,23.246.0.0/18,no-resolve', 'IP-CIDR,45.57.0.0/17', 'USER-AGENT,Netflix*', 'PROCESS-NAME,Netflix', 'IP-CIDR6,2a00:86c0::/32,no-resolve', 'RULE-SET,https://rules.example.com/nested.list'].join('\n') },
    'https://rules.example.com/nested.list': { text: 'DOMAIN-SUFFIX,nested.example.com' },
    'https://rules.example.com/ai.list': { text: 'DOMAIN-SUFFIX,openai.com\nIP-CIDR,1.2.3.0/24' },
    'https://rules.example.com/ads.txt': { text: '# ads\n.ads.example.com\ntracker.example.com' },
  };
  const input = { sections, resolvedGroups: resolved, externalLists: { Airport: { text: ext } }, rulesets };
  const res = A.generate(input);
  const sg = res.surge.text, my = res.mihomo.text;
  writeText('sample.conf', sg);
  writeText('sample.yaml', my);

  // iPhone 配置
  const sgs = A.splitSections(sg);
  ['http-listen', 'socks5-listen', 'http-api', 'bypass-tun', 'replica', 'loglevel', 'doh-server'].forEach(k => lacks(sgs['General'], k + ' =', 'iPhone [General] 不导出 ' + k));
  ['encrypted-dns-server', 'ipv6', 'skip-proxy', 'allow-wifi-access', 'proxy-test-url'].forEach(k => has(sgs['General'], k + ' =', 'iPhone [General] 导出 ' + k));
  has(sgs['Proxy'], 'AP | 🇭🇰 香港 01 = trojan', '外部节点带前缀导出');
  lacks(sgs['Proxy'], 'Traffic: 1 GB', '信息节点被筛选掉');
  lacks(sgs['Proxy'], 'Unused =', '没人引用的节点不导出');
  lacks(sgs['Proxy'], 'EXT =', 'external 不导出');
  lacks(sgs['Proxy'], 'WG =', 'wireguard 默认不导出');
  ok(!/policy-path|include-other-group|policy-regex-filter|external-policy/.test(sgs['Proxy Group']), '分组展平后不含引入参数');
  lacks(sgs['Proxy Group'], 'Airport =', '没人引用的隐藏来源组不导出');
  has(sgs['Proxy Group'], 'Proxies = select, HK, US, "Name, with comma", "AP | 🇭🇰 香港 01"', '分组成员按 Surge 解析结果展开');
  has(sgs['Proxy Group'], 'icon-url=https://example.com/p.png', '保留图标');
  lacks(sgs['Proxy'], 'H2C =', 'h2-connect 不导出给 iPhone');
  lacks(sgs['Proxy'], 'TT-N =', 'trust-tunnel 不导出给 iPhone');
  has(sgs['Proxy Group'], 'OnlyBad = select, REJECT', '成员全被去掉的分组写 REJECT');
  ok(res.report.nodes.some(n => n.name === 'H2C' && n.target === 'Surge'), '报告记录 Surge iOS 不支持而跳过的节点');
  // 兜底展开：去掉 Surge 的解析结果后，靠 include-other-group + 正则也能得到同样的成员
  {
    const rg = JSON.parse(JSON.stringify(resolved));
    delete rg.HK; delete rg.US; delete rg.Proxies;
    const r2 = A.generate(Object.assign({}, input, { resolvedGroups: rg }), {});
    const s2 = A.splitSections(r2.surge.text)['Proxy Group'];
    has(s2, 'HK = url-test, "AP | 🇭🇰 香港 01", "AP | 🇭🇰 香港 02"', '兜底展开：正则只取香港节点');
    has(s2, 'US = fallback, "AP | 🇺🇸 美国 01"', '兜底展开：正则只取美国节点');
    has(s2, 'Proxies = select, HK, US, "Name, with comma", "AP | 🇭🇰 香港 01", "AP | 🇭🇰 香港 02", "AP | 🇺🇸 美国 01"', '兜底展开：显式成员在前，引入成员在后');
  }
  has(sgs['Proxy Group'], 'Net = subnet, default = Proxies', 'subnet 分组原样保留');
  lacks(sg, 'ca-p12', '不带 MITM 证书');
  lacks(sg, 'ca-passphrase', '不带证书密码');
  has(sg, 'hostname = *.example.com', '保留 MITM 主机名');
  lacks(sg, '/Users/someone/local.list', '本地规则集被去掉');
  lacks(sgs['Host'], 'corp.example.com', '指向内网 DNS 的 [Host] 去掉');
  has(sgs['Host'], 'taobao.com = server:223.6.6.6', '保留公共 DNS 映射');
  lacks(sg, 'local-s', '本地脚本去掉');
  has(sg, 'remote-s', '远程脚本保留');
  ok(!sgs['DHCP'] && !sgs['WireGuard office'], '不导出 [DHCP] 与 [WireGuard]');
  has(sgs['Ruleset MyInline'] || '', 'DOMAIN-SUFFIX,inline.example.com', '内联规则集保留');
  has(sgs['Rule'], 'FINAL,Final,dns-failed', '保留 FINAL');

  // mihomo 配置
  const Y = {};
  my.split('\n').forEach(l => { const m = /^  - (\{.*\})$/.exec(l); if (m) { const o = JSON.parse(m[1]); if (o.name) Y[o.name] = o; } });
  eq([Y['HTTP-A'].type, Y['HTTP-A'].username, Y['HTTP-A'].password], ['http', 'user', 'pass'], 'http 节点');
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
  eq([Y['TUIC-J'].token, Y['TUIC-J'].alpn], ['tok', ['h3']], 'tuic v4');
  eq([Y['TUIC5-K'].uuid, Y['TUIC5-K']['disable-sni'], Y['TUIC5-K'].sni], ['12345678-1234-1234-1234-123456789012', true, undefined], 'tuic v5 sni=off');
  eq([Y['HY2-L'].ports, Y['HY2-L']['hop-interval'], Y['HY2-L'].obfs, Y['HY2-L'].down], ['1234,5000-6000', 30, 'salamander', undefined], 'hysteria2');
  eq([Y['ANY-M']['disable-reuse'], Y['ANY-M'].udp], [true, true], 'anytls');
  eq([Y['TT-N'].type, Y['TT-N'].quic, Y['TT-N'].udp], ['trusttunnel', true, false], 'trust-tunnel');
  ok(!Y['H2C'] && !Y['EXT'] && !Y['WG'], '不支持的类型被跳过');
  eq(Y['Chain-O']['dialer-proxy'], 'HTTP-A', 'underlying-proxy → dialer-proxy');
  ok(!Y['Name, with comma'], '名称含逗号的节点被跳过');
  eq(Y['Proxies'].proxies, ['HK', 'US'].concat(AP), 'Proxies 成员按 Surge 顺序，去掉不可用项');
  eq([Y['HK'].type, Y['HK'].interval, Y['HK'].tolerance, Y['HK'].timeout, Y['HK'].url], ['url-test', 300, 50, 4000, 'http://www.gstatic.com/generate_204'], 'url-test 参数');
  eq([Y['US'].type, Y['US'].interval], ['fallback', 600], 'fallback 缺省 interval 600');
  eq([Y['LB'].strategy], ['consistent-hashing'], 'load-balance persistent');
  eq([Y['SMART'].type, Y['SMART'].proxies], ['url-test', ['TROJAN-I', 'VMESS-H']], 'smart → url-test');
  eq([Y['Net'].type, Y['Net'].proxies], ['select', ['Proxies', 'DIRECT', 'HK']], 'subnet → select');
  eq(Y['OnlyBad'].proxies, ['REJECT'], '空分组写 REJECT');
  eq(Y['Proxies'].icon, 'https://example.com/p.png', 'icon');
  ok(!Y['Airport'], '隐藏来源组不导出');
  const rules = my.split('\n').filter(l => /^  - "/.test(l)).map(l => JSON.parse(l.slice(4)));
  const hasRule = (r, msg) => ok(rules.includes(r), msg + '（缺少规则：' + r + '）');
  hasRule('DOMAIN-SUFFIX,xn--fiq228c.cn,DIRECT', '中文域名转 punycode');
  hasRule('IP-CIDR,10.0.0.0/8,DIRECT,no-resolve', 'no-resolve 放在最后');
  hasRule('IP-CIDR,1.1.1.1/32,Proxies', '裸 IP 补 /32');
  hasRule('IP-ASN,13335,Proxies,no-resolve', 'IP-ASN 去掉 AS');
  hasRule('DOMAIN-WILDCARD,api-*.example.com,HK', 'DOMAIN-WILDCARD');
  hasRule('DST-PORT,50000-65535,DIRECT', 'DEST-PORT >=');
  hasRule('NETWORK,udp,Proxies', 'PROTOCOL,UDP → NETWORK');
  hasRule('AND,((NETWORK,udp),(DST-PORT,443)),REJECT', '逻辑规则 AND');
  hasRule('OR,((DOMAIN,a.example.com)),LB', 'OR 去掉不支持的分支');
  hasRule('NOT,((DOMAIN-SUFFIX,b.example.com)),SMART', 'NOT');
  ok(!rules.some(r => /USER-AGENT|URL-REGEX|PROCESS-NAME|STUN|DEVICE|SYSTEM|local\.list|comma\.example/.test(r)), '不支持的规则被丢弃');
  ok(rules.some(r => /^AND,\(\(OR,\(\(RULE-SET,rs1_d\),\(RULE-SET,rs1_c\),\(RULE-SET,rs1_in,no-resolve\),\(RULE-SET,rs1_i\)\)\),\(NETWORK,tcp\)\),US$/.test(r)), '逻辑规则里的规则集展开');
  hasRule('RULE-SET,rs1_d,Net', '同一规则集复用');
  hasRule('RULE-SET,rs1_in,Net,no-resolve', '规则集里带 no-resolve 的 IP 单独成组');
  hasRule('RULE-SET,rs1_i,Net', '规则集里不带 no-resolve 的 IP');
  hasRule('RULE-SET,rs2_in,US,no-resolve', '规则集行带 no-resolve 时全部 IP 不解析');
  hasRule('RULE-SET,rs3_d,REJECT', 'DOMAIN-SET');
  hasRule('MATCH,Final', 'FINAL → MATCH');
  eq(rules[rules.length - 1], 'NETWORK,udp,REJECT', 'MATCH 之后追加 UDP 拒绝');
  {
    const direct = A.generate({ sections: A.splitSections(conf.replace('[General]\n', '[General]\nudp-policy-not-supported-behaviour = DIRECT\n')), resolvedGroups: resolved, externalLists: { Airport: { text: ext } }, rulesets }).mihomo.text;
    lacks(direct, '"NETWORK,udp,REJECT"', 'udp-policy-not-supported-behaviour = DIRECT 时不追加 UDP 拒绝');
  }
  has(my, '"+.netflix.com"', '规则集 DOMAIN-SUFFIX → +.');
  has(my, '"+.nested.example.com"', '嵌套规则集展开');
  has(my, '"DOMAIN-KEYWORD,nflx"', 'classical 规则集');
  has(my, '"+.ads.example.com"', 'DOMAIN-SET .x → +.x');
  lacks(my, 'Netflix*', '规则集里的 USER-AGENT 被丢弃');
  has(my, '"+.inline.example.com"', '内联规则集');
  has(my, '"https://dns.example.com/dns-query#h3=true"', 'h3:// DNS 转换');
  has(my, '"taobao.com":"223.6.6.6"', 'nameserver-policy');
  lacks(my, '192.168.1.1', 'mihomo 不带内网 DNS');
  has(my, '"+.dev":"6.7.8.9"', 'hosts 通配');
  has(my, '"foo.example.com":"bar.example.com"', 'hosts 别名');
  has(my, '"+.srv.nintendo.net"', 'always-real-ip → fake-ip-filter');
  lacks(my, 'excluded.com', 'always-real-ip 的排除项不进 fake-ip-filter');
  eq(A.checkYaml(my), [], 'YAML 回读检查');
  ok(/最低 mihomo 内核版本：1\.19\.\d+/.test(my), '标注最低内核版本');

  // 自检：OnlyBad 被规则引用且为空 → 不通过
  ok(!res.check.ok && res.check.reasons.some(x => /OnlyBad/.test(x)), '自检拦住被规则引用的空分组');
  // 去掉这条规则后自检通过
  const sections2 = A.splitSections(conf.replace('DOMAIN,bad.example.com,OnlyBad\n', ''));
  const res2 = A.generate({ sections: sections2, resolvedGroups: resolved, externalLists: { Airport: { text: ext } }, rulesets });
  ok(res2.check.ok, '自检通过：' + JSON.stringify(res2.check.reasons));
  // 节点数骤降
  const res3 = A.generate({ sections: sections2, resolvedGroups: resolved, externalLists: { Airport: { text: ext } }, rulesets }, { prev: { nodes: 1000 } });
  ok(!res3.check.ok && res3.check.reasons.some(x => /降至/.test(x)), '自检拦住节点数骤降');
  // 成员找不到定义
  const res4 = A.generate({ sections: sections2, resolvedGroups: Object.assign({}, resolved, { HK: R(['AP | 不存在的节点']) }), externalLists: { Airport: { text: ext } }, rulesets });
  ok(!res4.check.ok && res4.check.reasons.some(x => /缺少定义/.test(x)), '自检拦住找不到定义的成员');

  // 报告不含敏感信息
  const rep = JSON.stringify(res.report);
  lacks(rep, 'SECRET', '报告不含订阅密钥');
  lacks(rep, 'sspw', '报告不含节点密码');

  // CI 额外校验：把规则集里每一行当作顶层规则
  if (outDir || (Array.isArray(globalThis.arguments) && globalThis.arguments[0] === 'dump')) {
    const strict = [];
    let inPayload = false, beh = null;
    my.split('\n').forEach(l => {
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
    const strictYaml = my.replace(/\nrule-providers:[\s\S]*?\nrules:\n/, '\nrules:\n').replace(/^  - "RULE-SET,.*$/mg, '').replace(/^  - "AND,\(\(OR,\(\(RULE-SET.*$/mg, '').replace(/\nrules:\n/, '\nrules:\n' + strict.map(r => '  - ' + JSON.stringify(r)).join('\n') + '\n');
    writeText('strict.yaml', strictYaml);
  }

  log((fail ? '❌ ' : '✅ ') + pass + ' 项通过，' + fail + ' 项失败');
  if (fail && isNode) process.exit(1);
})();
