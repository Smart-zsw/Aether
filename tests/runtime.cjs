/* 运行时测试：加载构建产物 dist/Aether.js，在 Surge 替身环境（tests/support/surge-mock.cjs）中
 * 模拟定时任务、事件、订阅请求与管理页（页面外壳、JSON 接口、公网登录）。
 *   jsc：/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/runtime.cjs（在仓库根目录执行）
 *   node：node tests/runtime.cjs
 */
(function () {
  const G = globalThis;
  G.__AETHER_NO_MAIN = true;
  const isNode = typeof process !== 'undefined' && process.versions && process.versions.node;
  let readText, createSurgeMock;
  if (isNode) {
    const fs = require('fs'), path = require('path'), vm = require('vm');
    const root = path.join(__dirname, '..');
    readText = p => fs.readFileSync(path.join(root, p), 'utf8');
    createSurgeMock = require('./support/surge-mock.cjs');
    vm.runInThisContext(readText('dist/Aether.js'));
  } else {
    readText = p => readFile(p);
    load('tests/support/surge-mock.cjs');
    createSurgeMock = G.AetherSurgeMock;
    load('dist/Aether.js');
  }
  const A = G.__AetherCore;
  A.cfg.apiTimeoutMs = 1;
  const log = isNode ? console.log : print;
  let pass = 0, fail = 0;
  const ok = (cond, msg) => { if (cond) pass++; else { fail++; log('✗ ' + msg); } };
  const eq = (a, b, msg) => ok(JSON.stringify(a) === JSON.stringify(b), msg + '\n    期望 ' + JSON.stringify(b) + '\n    实际 ' + JSON.stringify(a));

  // ── 替身环境 ──
  const ADMIN = 'AdminKey0123456789abcdef';
  const ARGS = 'host=aether.example.com&port=8443&admin=' + ADMIN + '&module=1';
  const AIRPORT = 'https://nebula.example.com/sub?token=SECRET';
  const RULES_NETFLIX = 'https://raw.githubusercontent.com/example/surge-rules/release/geosite/netflix.list';
  const S = A.splitSections(readText('tests/fixtures/sample.conf'));
  S.Rule = 'DOMAIN-SET,' + RULES_NETFLIX + ',Proxies\n' + S.Rule;
  // 规则集之后以 Hysteria2 节点为策略的规则：Quantumult X 的规则段逐行按版本渲染
  S.Proxy += '\nHY-Q = hysteria2, hq.example.com, 443, password=p, sni=hq.example.com';
  S.Rule = S.Rule.replace('\n', '\nDOMAIN,hq-only.example.com,HY-Q\n');
  const airportYaml = [
    'proxies:',
    '  - {name: "剩余流量：10 GB", type: trojan, server: info.example.com, port: 443, password: x}',
    '  - {name: "🇭🇰 香港 01", type: trojan, server: hk1.example.com, port: 443, password: a, sni: hk.example.com}',
    '  - {name: "香港 02", type: vless, server: hk2.example.com, port: 443, uuid: 99999999-2222-3333-4444-555555555555, tls: true, servername: hk2.example.com, client-fingerprint: firefox, network: ws, ws-opts: {path: /ws}}',
    '  - {name: "美国 01", type: hysteria2, server: us1.example.com, port: 443, password: b, sni: us1.example.com}',
    '  - {name: "老 SSR", type: ssr, server: ssr.example.com, port: 443, cipher: aes-256-cfb, password: p, protocol: origin, obfs: plain}',
  ].join('\n');
  const airport = { headers: { 'Subscription-Userinfo': 'upload=1073741824; download=1073741824; total=107374182400; expire=1798000000' }, body: airportYaml };
  const env = createSurgeMock({
    sections: S,
    argument: ARGS,
    resources: {
      [AIRPORT]: airport,
      'https://rules.example.com/stream.list': 'DOMAIN-SUFFIX,netflix.com\nIP-CIDR,23.246.0.0/18,no-resolve',
      'https://rules.example.com/ai.list': 'DOMAIN-SUFFIX,openai.com',
      'https://rules.example.com/ads.txt': '.ads.example.com',
      [RULES_NETFLIX]: '.netflix.com\nnetflix.net\n.nflxvideo.net\n',
    },
    // 模拟「包含所有代理策略」：订阅写入的节点出现在 Proxies 组中
    groups: e => ({
      Proxies: [{ name: 'HK', isGroup: true }, { name: 'US', isGroup: true }, { name: 'Name, with comma' }]
        .concat(String(e.sections.Proxy).split('\n').filter(l => /^Nebula \| /.test(l)).map(l => ({ name: l.split(' = ')[0] }))),
      HK: [{ name: 'TROJAN-I' }], US: [{ name: 'VMESS-H' }], LB: [{ name: 'TROJAN-I' }, { name: 'VMESS-H' }],
      SMART: [{ name: 'TROJAN-I' }, { name: 'VMESS-H' }],
      Manual: [{ name: 'HTTP-A' }, { name: 'TROJAN-I' }, { name: 'VMESS-H' }], OnlyBad: [{ name: 'TROJAN-I' }],
      Final: [{ name: 'Proxies', isGroup: true }, { name: 'DIRECT' }], Airport: [],
    }),
  });
  const request = env.request;

  const ADM = 'http://aether.surge/aether/' + ADMIN + '/';
  const JSONH = { 'Content-Type': 'application/json' };
  const LOCALH = Object.assign({ Origin: 'http://aether.surge' }, JSONH);
  const parse = r => { try { return JSON.parse(r.body); } catch (e) { return null; } };
  /** 本机入口的只读接口：返回 {status, data}。 */
  const api = async path => { const r = (await request(ADM + 'api/' + path)).response; return { status: r.status, data: parse(r) }; };
  /** 本机入口的操作：返回 {ok, message, data}。 */
  const act = async (name, params) => parse((await request(ADM + 'api/action', { body: JSON.stringify(Object.assign({ do: name }, params || {})), headers: LOCALH })).response);
  const preview = async (scope, ops) => parse((await request(ADM + 'api/preview', { body: JSON.stringify({ scope, ops }), headers: LOCALH })).response);
  const SUBURL = () => 'http://aether.example.com:8443/aether/' + JSON.parse(env.store['aether.settings']).token + '/';
  const cur = () => JSON.parse(env.store['aether.current'] || 'null');
  const subs = () => JSON.parse(env.store['aether.subs'] || '[]');

  const steps = [
    async () => {
      // 默认全局规则只在首次运行时写入；用户删掉后不会被补回
      ok(A.initDefaults() && !A.initDefaults(), '默认全局规则只在首次运行时写入');
      const st = JSON.parse(env.store['aether.settings']);
      st.globalOps = [];
      env.store['aether.settings'] = JSON.stringify(st);
      ok(!A.initDefaults() && !JSON.parse(env.store['aether.settings']).globalOps.length, '用户删除默认规则后不会被补回');
      st.globalOps = JSON.parse(JSON.stringify(A.DEFAULT_GLOBAL_OPS));
      env.store['aether.settings'] = JSON.stringify(st);
    },
    async () => {
      await env.asCron();
      const c = cur();
      ok(c && c.body.surge.includes('DOMAIN-SET,' + RULES_NETFLIX), 'Surge 配置原样保留规则集地址');
      ok(/\+\.netflix\.com/.test(c.body.clash) && /\+\.nflxvideo\.net/.test(c.body.clash), 'Clash 配置中规则集转换为 Clash 的域名写法');
    },
    async () => {
      // 本机入口的安全约束
      const r = (await request(ADM)).response;
      const csp = r.headers['Content-Security-Policy'];
      ok(/script-src 'self'/.test(csp) && !/unsafe-inline|nonce/.test(csp) && /frame-ancestors 'none'/.test(csp) && !/<script>/.test(r.body), 'CSP 只允许同源脚本，页面外壳没有内联脚本');
      eq((await request(ADM + 'api/action', { body: '{"do":"regen"}', headers: JSONH })).response.status, 403, '写操作缺少 Origin 时拒绝');
      eq((await request(ADM + 'api/action', { body: '{"do":"regen"}', headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example.com' } })).response.status, 403, '拒绝跨站提交');
      eq((await request(ADM + 'api/action', { body: 'do=regen', headers: { Origin: 'http://aether.surge' } })).response.status, 415, '写接口只接受 JSON（跨站表单无法绕过预检）');
      eq((await request(ADM + 'api/settings', { ip: '198.51.100.7' })).response.status, 404, '经反向代理转发的请求不能进入本机入口');
      eq((await request(ADM.replace('aether.surge', 'aether.example.com:8443'))).response.status, 404, '订阅域名上不提供本机入口');
    },
    async () => {
      // 添加订阅并写入 [Proxy]
      ok((await act('sub-add', { name: 'Nebula', url: AIRPORT, website: '  https://nebula.example.com/#/home  ' })).ok, '添加订阅');
      const px = env.sections.Proxy;
      ok(/^Nebula \| 🇭🇰 香港 01 = trojan, hk1\.example\.com, 443/m.test(px) && !/剩余流量/.test(px) && !/老 SSR/.test(px) && /^HTTP-A = http/m.test(px),
        '节点带标识写入；信息条目与 Surge 不支持的节点不写入；原有节点保留');
      eq(env.httpGets.find(o => o.url === AIRPORT).policy, 'DIRECT', '订阅直连下载');
      await A.syncProxy();
      await A.syncProxy();
      eq(env.sections.Proxy, px, '重复同步不产生重复行');
      const all = JSON.stringify([(await api('subs')).data, (await api('overview')).data, (await api('subs/' + subs()[0].id)).data, (await api('clients')).data]);
      ok(!/SECRET/.test(all), '接口不输出完整的机场订阅地址');
    },
    async () => {
      const id = subs()[0].id;
      const save = extra => act('sub-save', Object.assign({ id, name: 'Nebula' }, extra));
      const detail = async () => (await api('subs/' + id)).data.website;
      for (const bad of ['javascript:alert(1)', '//example.com', 'https://user@example.com', AIRPORT + '#/home']) {
        ok(!(await save({ website: bad })).ok, '拒绝可执行链接、账户信息和误填的订阅地址');
      }
      eq(await detail(), 'https://nebula.example.com/#/home', '无效输入不覆盖原官网');
      const next = 'http://portal.example.org:8080/account?lang=zh';
      const gets = env.httpGets.length, api0 = G.$httpAPI;
      let accessed = false;
      G.$httpAPI = (...args) => { accessed = true; return api0(...args); };
      try {
        ok((await save({ website: next })).ok, '只改官网时保存成功');
        eq((await api('subs')).data.subs[0].website, next, '列表保留官网端口和查询参数');
        await save({ website: '' });
      } finally { G.$httpAPI = api0; }
      eq([await detail(), subs()[0].url, env.httpGets.length, accessed], ['', AIRPORT, gets, false], '修改与清空官网不影响订阅地址，不下载或同步配置');
    },
    async () => {
      // 下载身份「自动」的尝试顺序与停止条件
      const id = subs()[0].id;
      const save = extra => act('sub-save', Object.assign({ id, name: 'Nebula', tagMode: 'default', enabled: true }, extra));
      const sd0 = JSON.parse(env.store['aether.sub.' + id]);
      delete sd0.uaUsed;
      env.store['aether.sub.' + id] = JSON.stringify(sd0);
      env.resources[AIRPORT] = o => (/^(clash\.meta|Shadowrocket)/.test(o.headers['User-Agent']) ? { status: 503, body: '{"code":503}' } : airport);
      env.httpGets = [];
      let r = await act('sub-update', { id });
      eq([r.ok, env.httpGets.map(o => o.headers['User-Agent'].split('/')[0])], [true, ['clash.meta', 'Shadowrocket', 'Stash']], '自动依次尝试身份直到成功');
      env.httpGets = [];
      await act('sub-update', { id });
      eq(env.httpGets.map(o => o.headers['User-Agent'].split('/')[0]), ['Stash'], '下次优先使用上次成功的身份');
      env.resources[AIRPORT] = { status: 503, body: '{"code":503}' };
      env.httpGets = [];
      r = await act('sub-update', { id });
      ok(!r.ok && env.httpGets.length === 5, '自动最多尝试 5 种身份：' + env.httpGets.length);
      env.resources[AIRPORT] = { body: 'proxies:\n  - {name: "⛔请更新订阅", type: ss, server: 127.0.0.1, port: 1, cipher: aes-128-gcm, password: x}' };
      env.httpGets = [];
      r = await act('sub-update', { id });
      ok(!r.ok && env.httpGets.length === 1 && /Nebula \| /.test(env.sections.Proxy), '订阅只返回提示条目时立即停止、不换身份，并保留上次的节点：' + env.httpGets.length);
      env.resources[AIRPORT] = null;
      env.httpGets = [];
      r = await act('sub-update', { id });
      ok(!r.ok && env.httpGets.length === 2 && /Nebula \| /.test(env.sections.Proxy), '连接失败时只重试一次、不换身份，并保留上次的节点：' + env.httpGets.length);
      env.resources[AIRPORT] = airport;

      // 错过更新时间不补：启动时不下载；关闭自动更新后定时任务也不下载
      const pulled = () => env.httpGets.some(o => o.url === AIRPORT);
      const summary = 'aether.sub.' + id + '.summary';
      env.store[summary] = JSON.stringify(Object.assign(JSON.parse(env.store[summary]), { at: 1 }));
      env.httpGets = [];
      await env.asEvent('engine-started');
      ok(!pulled(), '启动时不补更');
      await save({ uaPreset: 'auto', autoUpdate: false });
      await env.asCron();
      ok(!pulled() && /Nebula \| /.test(env.sections.Proxy), '关闭自动更新后定时任务不下载，已写入的节点保留');

      // 没有订阅参与自动更新时，定时任务只在配置有变化时重新生成；规则集下载失败时配置没变也重试；正常完成不写 Surge 的最近事件
      await save({ uaPreset: 'auto', autoUpdate: false });
      const book = [], logbook0 = G.$surge.logbook, rules0 = env.sections.Rule;
      const state = () => JSON.parse(env.store['aether.state']);
      const patch = o => { env.store['aether.state'] = JSON.stringify(Object.assign(state(), o)); };
      G.$surge.logbook = x => book.push(x);
      await env.asEvent('profile-reloaded');
      patch({ lastRunAt: 1, retryAt: null });
      env.httpGets = [];
      await env.asCron();
      ok(state().lastRunAt === 1 && !env.httpGets.length, '没有变化时定时任务不下载、不重新生成');
      env.sections.Rule = 'DOMAIN,cron.example.com,DIRECT\n' + rules0;
      await env.asCron();
      ok(cur().body.clash.includes('cron.example.com') && !book.length, '配置有变化时定时任务重新生成，不写最近事件');
      const flaky = 'https://rules.example.com/flaky.list';
      env.sections.Rule = 'RULE-SET,' + flaky + ',DIRECT\n' + rules0;
      await env.asCron();
      ok(!cur().body.clash.includes('flaky.example.com') && state().retryAt > state().lastRunAt, '规则集下载失败时记下重试时间');
      env.resources[flaky] = 'DOMAIN,flaky.example.com';
      await env.asCron();
      ok(!cur().body.clash.includes('flaky.example.com'), '重试时间未到时不反复下载');
      patch({ retryAt: 1 });
      await env.asCron();
      ok(cur().body.clash.includes('flaky.example.com'), '重试时间到后，配置没有变化也补上下载失败的规则集');
      env.store['aether.managed'] = env.store['aether.managed'].replace('"client-fingerprint":"firefox"', '"client-fingerprint":"safari"');
      await env.asCron();
      ok(/"client-fingerprint":"safari"/.test(cur().body.clash), '只有其他客户端用到的节点参数变化时也重新生成');
      G.$surge.logbook = logbook0;
      env.sections.Rule = rules0;
      await env.asEvent('profile-reloaded');

      // 自定义时间写入 [Script]，用户自己的脚本不受影响；到点只更新使用这个时间的订阅
      const user = env.sections.Script;
      const tasks = () => String(env.sections.Script).split('\n').filter(A.isScheduleLine);
      const second = 'https://second.example.com/sub';
      env.resources[second] = airport;
      const id2 = (await act('sub-add', { name: 'Second', url: second, autoUpdate: '0 20 * * *' })).data.id;
      await save({ uaPreset: 'auto', autoUpdate: ' 30 7,19 * * * ' });
      ok(tasks().length === 2 && env.sections.Script.startsWith(user.trimEnd()) && !env.sections.Script.includes(ADMIN), '每个不同的时间写入一条任务，用户的脚本保留，不含管理密钥');
      env.httpGets = [];
      await env.asLine(tasks().find(l => l.includes('30 7,19')));
      ok(pulled() && !env.httpGets.some(o => o.url === second), '到点只更新使用这个时间的订阅');
      env.httpGets = [];
      await env.asCron();
      ok(!pulled(), '模块的定时任务不更新自定义时间的订阅');
      await env.asEvent('profile-reloaded');
      const exported = cur().body, idle = () => A.regenerate(A.parseArgs(ARGS), 'profile-reloaded');
      await save({ uaPreset: 'auto', autoUpdate: '45 7 * * *' });
      eq([tasks().some(l => l.includes('45 7')), await idle()], [true, { skipped: 'unchanged' }], '只改更新时间时不重新生成');
      env.sections.Script += '\nmine = type=cron,cronexp="0 3 * * *",script-path=https://example.com/mine.js';
      ok(!(await idle()).skipped, '用户的脚本变化时照常重新生成');
      ok(user.trim() && !/Aether 订阅更新/.test(JSON.stringify(exported)), '导出的配置不含本机的更新任务');

      // 切换到没有任务的配置后补写，内容一致时不再写入；段只读时说明原因，设置照常保存
      env.sections.Script = user;
      await env.asEvent('profile-reloaded');
      const rev = env.revision;
      await env.asEvent('profile-reloaded');
      ok(tasks().length === 2 && env.revision === rev, '切换配置后补写更新任务，内容一致时不重复写入');
      const api0 = G.$httpAPI;
      G.$httpAPI = (m, p, body, cb) => api0(m, p, body, r => cb(p === '/v1/profiles/section' && m === 'GET' && body.name === 'Script' ? Object.assign(r, { editable: false }) : r));
      const ro = await act('sub-save', { id: id2, name: 'Second', tagMode: 'default', enabled: true, autoUpdate: '0 21 * * *' });
      G.$httpAPI = api0;
      ok(!ro.ok && /已保存/.test(ro.message) && /不可编辑/.test(ro.message) && subs()[1].autoUpdate === '0 21 * * *', '[Script] 只读时说明原因，设置已保存');
      ok((await api('overview')).data.alerts.some(a => /更新时间写入/.test(a.text)), '总览提示更新时间没有写入');

      // 同时到点的两个任务：写入 [Proxy] 时配置已被另一个任务改过，用最新的内容重来，两边的改动都保留
      env.resources[AIRPORT] = Object.assign({}, airport, { body: airportYaml.replace('香港 02', '香港 03') });
      let raced = false;
      G.$httpAPI = (m, p, body, cb) => {
        if (!raced && m === 'POST' && body.name === 'Proxy') { raced = true; env.sections.Proxy = 'RACE = http, race.example.com, 80\n' + env.sections.Proxy; }
        return api0(m, p, body, cb);
      };
      const up = await act('sub-update', { id });
      G.$httpAPI = api0;
      ok(raced && up.ok && /^RACE = /m.test(env.sections.Proxy) && /香港 03/.test(env.sections.Proxy), '写入冲突时用最新的配置重来');
      env.sections.Proxy = env.sections.Proxy.replace(/^RACE = .*\n/m, '');
      env.resources[AIRPORT] = airport;
      await act('sub-update', { id });

      // 跟随全局的订阅使用全局时间；停用、删除与改回默认时间后移除任务，[Script] 恢复原样
      await save({ uaPreset: 'auto', autoUpdate: null });
      await act('auto-update-default', { enabled: true, cron: '15 6 * * *' });
      ok(tasks().length === 2 && tasks().some(l => l.includes('"15 6 * * *"')), '跟随全局的订阅使用全局时间');
      const bad = await act('auto-update-default', { enabled: true, cron: '0 25 * * *' });
      ok(!bad.ok && JSON.parse(env.store['aether.settings']).autoUpdateCron === '15 6 * * *', '写法有误的时间不保存');
      await act('sub-enable', { id: id2, enabled: false });
      ok(tasks().length === 1, '停用订阅后移除它的任务');
      await act('auto-update-default', { enabled: false });
      eq(env.sections.Script.trim(), user.trim(), '全局关闭后移除任务，用户的脚本不变');
      await act('sub-remove', { id: id2 });
      await act('auto-update-default', { enabled: true, cron: A.DEFAULT_CRON });
      ok(!tasks().length, '默认时间由模块执行，不写入配置');
    },
    async () => {
      // 规则的作用范围与顺序：各订阅的规则作用于机场原名，全局规则作用于加标识后的名称
      const id = subs()[0].id, scope = 's.' + id;
      await act('op-add', { scope, type: 'rename.flag', form: { mode: 'add' } });
      ok(/^Nebula \| 🇭🇰 香港 02 = vless/m.test(env.sections.Proxy), '订阅规则作用于原名，标识在其后添加');
      await act('op-add', { scope: 'g', type: 'rename.regex', form: { rules: '香港 => HK' } });
      ok(/^Nebula \| 🇭🇰 HK 01 = /m.test(env.sections.Proxy), '全局规则作用于加标识后的名称');
      const px = env.sections.Proxy;
      const p = await preview(scope, subs()[0].ops.concat({ type: 'filter.region', args: { regions: ['US'], mode: 'keep' } }));
      ok(p.nodes.length === 1 && env.sections.Proxy === px, '预览尚未保存的规则，不写入配置');
      const n = subs()[0].ops.length;
      eq((await act('op-remove', { scope, index: 0, expect: { type: 'other' } })).message, '规则列表已变化，请刷新后重试', '页面看到的规则与服务端不一致时拒绝执行');
      eq(subs()[0].ops.length, n, '被拒绝的操作不改动规则');
    },
    async () => {
      // 导出：订阅节点用保存的节点对象转换（client-fingerprint: firefox 在 Surge 写法中没有对应项），通用订阅可被解析回节点；接口不输出配置正文
      await env.asEvent('profile-reloaded');
      const c = cur();
      const yamlLine = c.body.clash.split('\n').find(l => l.includes('HK 02'));
      ok(yamlLine && /"client-fingerprint":"firefox"/.test(yamlLine) && /"network":"ws"/.test(yamlLine), 'Clash 配置使用保存的节点对象');
      ok(A.parseSubscription(c.body.universal).nodes.some(x => x.name === 'Nebula | 🇭🇰 HK 01' && x.type === 'trojan'), '通用订阅可被解析回节点');
      const pub = (await api('publish')).data;
      ok(pub.counts && pub.counts.byTarget.clash.nodes > 0 && !('body' in pub), '发布接口不输出配置正文');
    },
    async () => {
      // 客户端显示的流量为已启用订阅的合计，应答时计算：增加、停用、删除订阅后不必重新发布
      const G = 1024 ** 3, at = cur().at;
      const usage = async () => (await request(SUBURL() + 'clash/Aether.yaml', { method: 'HEAD' })).response.headers['subscription-userinfo'];
      const one = 'upload=' + G + '; download=' + G + '; total=' + 100 * G + '; expire=1798000000';
      eq(await usage(), one, '一个订阅的流量');
      env.resources['https://extra.example.com/sub'] = { headers: { 'Subscription-Userinfo': 'upload=0; download=' + 3 * G + '; total=' + 50 * G + '; expire=1799000000' }, body: airportYaml };
      const id = (await act('sub-add', { name: 'Extra', url: 'https://extra.example.com/sub' })).data.id;
      eq(await usage(), 'upload=' + G + '; download=' + 4 * G + '; total=' + 150 * G + '; expire=1799000000', '两个订阅合计，到期取最晚');
      await act('sub-enable', { id, enabled: false });
      eq(await usage(), one, '停用的订阅不计入');
      await act('sub-enable', { id, enabled: true });
      await act('sub-remove', { id });
      eq(await usage(), one, '删除的订阅不计入');
      eq(cur().at, at, '流量变化不需要重新发布');
    },
    async () => {
      // 订阅地址：托管配置首行、令牌校验与限速、更换令牌
      const base = SUBURL();
      const r = (await request(base + 'surge/Aether.conf')).response;
      ok(r.status === 200 && r.body.indexOf('#!MANAGED-CONFIG ' + base.replace('http://', 'https://') + 'surge/Aether.conf interval=86400 strict=false\n') === 0, 'Surge 托管配置首行指向 HTTPS 订阅地址');
      // 其他客户端：配置里的 Aether 地址替换为订阅地址；规则集按客户端转换，只应答当前版本引用到的标识
      const https = base.replace('http://', 'https://');
      const quantumultXConf = (await request(base + 'quantumult-x/Aether.conf')).response;
      ok(quantumultXConf.status === 200 && !/\{\{\/?AETHER\}\}/.test(quantumultXConf.body) && quantumultXConf.body.includes(https + 'quantumult-x/Aether-Nodes.txt'), 'Quantumult X 主配置中的资源地址指向订阅地址');
      const rsUrl = (/(https:\/\/\S+\/rules\/quantumult-x\/d[0-9a-f]+\/[A-Za-z0-9_-]+\.list)/.exec(quantumultXConf.body) || [])[1] || '';
      const rs = (await request(rsUrl.replace('https://', 'http://'))).response;
      eq(rs.body, 'host-suffix, netflix.com, Proxies\nhost, netflix.net, Proxies\nhost-suffix, nflxvideo.net, Proxies\n', 'DOMAIN-SET 按 Quantumult X 写法转换，每行带策略');
      eq((await request(base + 'rules/quantumult-x/d0123456789abcdef/UHJveGllcw.list')).response.status, 404, '当前版本未引用的规则集返回 404');
      const nodes = (await request(base + 'quantumult-x/Aether-Nodes.txt')).response;
      ok(nodes.headers['subscription-userinfo'] && /tag=Nebula \| /.test(nodes.body), 'Quantumult X 节点资源带流量信息');
      // 按 User-Agent 中的版本渲染：Hysteria2 节点只给 1.9.0 起的版本；不同版本的正文不会因 ETag 互相命中缓存
      const hy2 = ua => request(base + 'quantumult-x/Aether-Nodes-Hysteria2.txt', { headers: { 'User-Agent': ua } }).then(d => d.response);
      const h19 = await hy2('Quantumult%20X/1.9.0 (iPhone)'), h18 = await hy2('Quantumult%20X/1.8.0 (iPhone)');
      ok(/^hysteria2=us1\.example\.com:443, .*tag=Nebula \| /m.test(h19.body) && h18.body === '' && h18.headers.ETag !== h19.headers.ETag, 'Hysteria2 节点只提供给 1.9.0 起的版本');
      eq((await request(base + 'quantumult-x/Aether-Nodes-Hysteria2.txt', { headers: { 'User-Agent': 'Quantumult%20X/1.8.0', 'If-None-Match': h19.headers.ETag } })).response.status, 200, '其他版本的 ETag 不命中缓存');
      eq((await request(base + 'quantumult-x/Aether-Nodes-Hysteria2.txt', { headers: { 'User-Agent': 'Quantumult%20X/1.9.5', 'If-None-Match': h19.headers.ETag } })).response.status, 304, '渲染结果相同的版本共用 ETag');
      // client 参数优先于 User-Agent：主配置中的 Aether 地址都带上规范化后的参数，规则段按同一版本渲染；无效参数忽略
      const qx = (q, ua) => request(base + 'quantumult-x/Aether.conf' + q, { headers: { 'User-Agent': ua } }).then(d => d.response);
      const aetherUrls = body => body.split('\n').filter(l => l.startsWith(https)).map(l => l.split(',')[0]);
      const pinned = await qx('?client=quantumult-x/1.9.0', 'Quantumult%20X/1.8.0');
      const pinnedUrls = aetherUrls(pinned.body);
      ok(pinnedUrls.length > 3 && pinnedUrls.every(x => x.endsWith('?client=quantumult-x/1.9.0')) && pinnedUrls.some(x => x.includes('Aether-Nodes-Hysteria2.txt')), 'client 参数优先于 User-Agent，主配置中的资源地址都带上参数');
      const pull = (await api('clients')).data.targets.find(t => t.id === 'quantumult-x').pull;
      ok(pull.client === 'Quantumult X 1.9.0' && pull.pinned, '拉取记录注明版本来自地址参数');
      for (const q of ['?client=quantumult-x/1.9.0%3Cx%3E', '?client=clash/1.9.0', '?client=quantumult-x/v1.9.0']) {
        const b = (await qx(q, 'Quantumult%20X/1.8.0')).body;
        ok(!b.includes('?client=') && !b.includes('Hysteria2'), '无效的 client 参数被忽略：' + q);
      }
      const segs = [];
      for (const x of pinnedUrls.filter(x => /\/rules\/quantumult-x\/s/.test(x))) segs.push({ x, r: (await request(x.replace('https://', 'http://'))).response });
      const seg = segs.find(o => /hq-only\.example\.com/.test(o.r.body));
      const segOld = seg && (await request(seg.x.split('?')[0].replace('https://', 'http://'), { headers: { 'User-Agent': 'Quantumult%20X/1.8.0' } })).response;
      ok(seg && segOld.status === 200 && !/hq-only/.test(segOld.body) && segOld.body.trim() && segOld.headers.ETag !== seg.r.headers.ETag, '规则段按版本渲染，ETag 随版本区分');
      eq((await request('http://aether.example.com:8443/aether/WrongToken0123456789abcdefabcdef/clash/Aether.yaml')).response.status, 404, '错误令牌 404');
      for (let i = 0; i < 20; i++) await request('http://aether.example.com:8443/aether/bad' + i + '/x' + i + '.txt', { ip: '198.51.100.9' });
      eq((await request(base + 'clash/Aether.yaml', { ip: '198.51.100.9' })).response.status, 429, '同一来源连续失败后限速');
      eq(await request('http://other.example.com/aether/x/clash/Aether.yaml'), {}, '其他域名放行');
      await act('token-rotate');
      eq([(await request(base + 'clash/Aether.yaml', { ip: '192.0.2.1' })).response.status, (await request(SUBURL() + 'clash/Aether.yaml', { ip: '192.0.2.1' })).response.status], [404, 200], '更换令牌后旧地址立即失效');
      for (let i = 0; i < 30; i++) await request(rsUrl.replace('https://', 'http://'), { ip: '192.0.2.2' });
      eq((await request(SUBURL() + 'clash/Aether.yaml', { ip: '192.0.2.2' })).response.status, 200, '换令牌后旧规则集地址不触发限速');
    },
    async () => {
      // 手动到期日保存日期原文；删除订阅只移除它自己的节点
      const id = subs()[0].id;
      await act('sub-save', { id, name: 'Nebula', manualExpire: 'date', manualDate: '2027-03-01' });
      eq(subs()[0].manual.date, '2027-03-01', '手动到期日保存日期原文，跨时区编辑不会漂移');
      await act('sub-save', { id, name: 'Nebula' });
      await act('sub-remove', { id });
      ok(!/Nebula \| /.test(env.sections.Proxy) && /^HTTP-A = /m.test(env.sections.Proxy), '删除订阅只移除其节点');
    },
    async () => {
      // 公网管理入口：默认关闭；登录的来源校验、会话、CSRF、凭据绑定、两步验证、锁定与注销
      eq((await request('http://aether.example.com:8443/aether/manage/login', { ip: '192.0.2.200' })).response.status, 404, '公网入口默认关闭');
      await act('public-admin', { enabled: true });
      const pubPath = (await api('settings')).data.publicUrl.replace(/^https:\/\/[^/]+/, '');
      const MAN = 'http://aether.example.com:8443' + pubPath;
      const ORIGIN = { Origin: 'https://aether.example.com:8443', 'Sec-Fetch-Site': 'same-origin' };
      const PW = 'password=' + ADMIN;
      const code = d => { const s = JSON.parse(env.store['aether.settings']); return A.totp(A.base32Decode(s.totpSecret || s.totpPending.secret), Math.floor(Date.now() / 30000) + d); };
      const login = async (body, ip, extra, base) => (await request((base || MAN) + 'login', { body, ip, headers: Object.assign({}, ORIGIN, extra || {}) })).response;
      const cookieOf = r => (/^__Host-aether=([A-Za-z0-9]+);/.exec(r.headers['Set-Cookie'] || '') || [])[1];
      const as = (cookie, path, opt) => {
        opt = opt || {};
        return request(MAN + (path || ''), Object.assign({}, opt, { headers: Object.assign({ Cookie: 'theme=1; __Host-aether=' + cookie }, opt.headers || {}) })).then(d => d.response);
      };
      const pact = (cookie, csrf, name, params, extra) => as(cookie, 'api/action', { body: JSON.stringify(Object.assign({ do: name }, params || {})), headers: Object.assign({}, JSONH, ORIGIN, csrf ? { 'X-Aether-CSRF': csrf } : {}, extra || {}) });

      eq((await request(MAN + 'login', { body: PW })).response.status, 403, '登录请求缺少 Origin 时拒绝');
      eq((await login(PW, null, { Origin: 'null' })).status, 403, 'Origin 为 null 时拒绝');
      let r = await login(PW);
      const c1 = cookieOf(r);
      ok(r.status === 303 && c1 && /; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=43200$/.test(r.headers['Set-Cookie']), '会话 Cookie 带 Secure、HttpOnly、SameSite=Strict');
      ok(!env.store['aether.sessions'].includes(c1), '服务端不保存会话令牌原文');
      r = await as(c1);
      const csrf = (/name="aether-csrf" content="([A-Za-z0-9]+)"/.exec(r.body) || [])[1];
      ok(/max-age=/.test(r.headers['Strict-Transport-Security']), '公网入口带 HSTS');
      eq((await pact(c1, null, 'regen')).status, 403, '缺少 CSRF 请求头时拒绝');
      eq((await pact(c1, (csrf[0] === 'x' ? 'y' : 'x') + csrf.slice(1), 'regen')).status, 403, 'CSRF 令牌错误时拒绝');
      eq((await pact(c1, csrf, 'regen', {}, { 'Sec-Fetch-Site': 'cross-site' })).status, 403, 'Sec-Fetch-Site 为跨站时拒绝');
      eq((await as('A'.repeat(43))).status, 303, '伪造的会话无效');
      eq(parse(await pact(c1, csrf, 'op-add', { scope: 'g', type: 'script', form: { code: 'return nodes;' } })).message, '自定义脚本只能在本机管理页添加或修改', '公网会话不能添加自定义脚本');
      eq((await as(c1, 'api/preview', { body: JSON.stringify({ scope: 'g', ops: [{ type: 'script', args: { code: 'return nodes;' } }] }), headers: Object.assign({}, JSONH, ORIGIN, { 'X-Aether-CSRF': csrf }) })).status, 403, '公网会话不能预览未保存的自定义脚本');

      // 更换管理密钥后已有会话失效
      const cKey = cookieOf(await login(PW, '192.0.2.62'));
      G.$argument = 'host=aether.example.com&port=8443&admin=AnotherKey0123456789';
      eq((await as(cKey, 'api/settings')).status, 401, '更换管理密钥后已有会话失效');
      G.$argument = ARGS;

      // 两步验证：开启后其他会话失效；验证码不能重复使用
      await pact(c1, csrf, 'totp-begin');
      const c0 = code(0);
      const cOther = cookieOf(await login(PW, '192.0.2.61'));
      ok(parse(await pact(c1, csrf, 'totp-confirm', { code: c0 })).ok, '开启两步验证');
      eq([(await as(c1, 'api/settings')).status, (await as(cOther, 'api/settings')).status], [200, 401], '开启两步验证后其他会话失效，当前会话保留');
      eq((await login(PW, '192.0.2.50')).status, 401, '缺少验证码时登录失败');
      eq((await login(PW + '&code=' + c0, '192.0.2.50')).status, 401, '同一验证码不能重复使用');
      const c2 = cookieOf(await login(PW + '&code=' + code(1), '192.0.2.50'));
      ok(!!c2, '密钥与验证码正确时登录成功');
      ok(!cookieOf(await login(PW + '&code=' + code(-1), '192.0.2.51')), '早于上次使用的验证码无效');

      // 锁定：单个来源与全局
      for (let i = 0; i < 5; i++) await login('password=wrong' + i, '198.51.100.77');
      eq((await login(PW + '&code=' + code(1), '198.51.100.77')).status, 429, '同一来源失败过多时锁定，正确的凭据也被拒绝');
      for (let i = 0; i < 20; i++) await login('password=wrong', '203.0.113.' + (100 + i));
      eq((await login(PW, '192.0.2.99')).status, 429, '全局失败过多时暂停所有登录');
      delete env.store['aether.loginfails'];

      // 会话过期与退出
      const ss = JSON.parse(env.store['aether.sessions']);
      const id1 = Object.keys(ss).find(k => ss[k].ip === '203.0.113.5');
      ss[id1].lastSeen -= 3 * 3600;
      env.store['aether.sessions'] = JSON.stringify(ss);
      eq((await as(c1)).status, 303, '空闲超时的会话失效');
      const csrf2 = (/name="aether-csrf" content="([A-Za-z0-9]+)"/.exec((await as(c2)).body) || [])[1];
      eq((await as(c2, 'api/logout', { body: '{}', headers: Object.assign({}, JSONH, ORIGIN) })).status, 403, '退出登录同样需要 CSRF 令牌');
      await as(c2, 'api/logout', { body: '{}', headers: Object.assign({}, JSONH, ORIGIN, { 'X-Aether-CSRF': csrf2 }) });
      eq((await as(c2)).status, 303, '退出后会话失效');

      // 更换入口地址与关闭
      const rot = await act('public-rotate');
      const MAN2 = 'http://aether.example.com:8443' + rot.data.path;
      eq((await request(MAN + 'login', { ip: '192.0.2.201' })).response.status, 404, '更换入口地址后旧地址失效');
      // 模拟时间推移：上次使用的验证码早于当前时间步，当前时间步的验证码未被使用过
      const st = JSON.parse(env.store['aether.settings']);
      st.totpLastStep = Math.floor(Date.now() / 30000) - 2;
      env.store['aether.settings'] = JSON.stringify(st);
      ok(!!cookieOf(await login(PW + '&code=' + code(0), '192.0.2.54', null, MAN2)), '在新入口地址用新的验证码登录，拿到会话 Cookie');
      await act('public-admin', { enabled: false });
      eq((await request(MAN2 + 'login', { ip: '192.0.2.202' })).response.status, 404, '关闭后入口不可访问');
      eq(JSON.parse(env.store['aether.sessions'] || '{}'), {}, '关闭时注销所有公网会话');
      delete env.store['aether.loginfails'];
    },
    async () => {
      // 生成锁与待重做
      env.store['aether.lock'] = JSON.stringify({ at: Math.floor(Date.now() / 1000), id: 'x' });
      eq(await A.regenerate(A.parseArgs(ARGS), 'cron', { full: true }), { busy: true, queued: true }, '锁被占用时不重复生成');
      ok(!!JSON.parse(env.store['aether.redo'] || 'null'), '拿不到锁时留下待重做标记');
      eq((await act('rollback')).message, '正在生成，请稍后再试', '生成任务进行中时不能回滚');
      delete env.store['aether.lock'];
      await A.regenerate(A.parseArgs(ARGS), 'cron', {});
      ok(!JSON.parse(env.store['aether.redo'] || 'null'), '待重做标记在生成后清除');
      eq(await A.regenerate(A.parseArgs(ARGS), 'cron', {}), { skipped: 'unchanged' }, '没有变化时跳过');
    },
    async () => {
      // 脚本换版本后的首个订阅请求：发布内容由旧版本生成、结构不同，先按当前版本重新生成再应答
      const version = A.VERSION;
      const old = cur();
      Object.assign(old, { version: '0.0.1', hash: '0', body: { 'surge-old': 'old' } });
      env.store['aether.current'] = JSON.stringify(old);
      const r = (await request(SUBURL() + 'surge/Aether.conf')).response;
      ok(r.status === 200 && r.body.includes('由 Aether ' + version + ' 根据') && cur().version === version && !!cur().body.surge, '换版本后首个订阅请求先按当前版本重新生成，再应答：' + r.status);
    },
    async () => {
      // 换版本后新版本未通过校验：订阅应答 503；配置没变时后续请求跳过生成，配置变化后照常重试
      const G = globalThis, api0 = G.$httpAPI, post0 = G.$notification.post;
      let reads = 0;
      const notes = [];
      G.$httpAPI = (method, path, body, cb) => { if (path === '/v1/profiles/section' && method === 'GET' && body.name === 'Rule') reads++; return api0(method, path, body, cb); };
      G.$notification.post = (title, sub, body) => notes.push(sub + '：' + body);
      const old = cur();
      Object.assign(old, { version: '0.0.1', hash: '0' });
      env.store['aether.current'] = JSON.stringify(old);
      const meta = JSON.parse(env.store['aether.current.meta']);
      meta.cur.version = '0.0.1';
      env.store['aether.current.meta'] = JSON.stringify(meta);
      const groups0 = env.sections['Proxy Group'], rules0 = env.sections.Rule;
      env.sections['Proxy Group'] = groups0 + '\nGhosty = select, NoSuchNode';
      env.sections.Rule = 'DOMAIN,ghost.example.com,Ghosty\n' + rules0;
      const url = SUBURL() + 'surge/Aether.conf';
      try {
        eq((await request(url)).response.status, 503, '换版本后新版本未通过校验时应答 503');
        ok(reads > 0 && notes.some(n => n.includes('Aether 已更新到 ' + A.VERSION + '，但新版本未通过校验，订阅暂时不可用')), '通知说明订阅暂时不可用：' + JSON.stringify(notes));
        ok((await api('publish')).data.stale === A.VERSION, '发布页能看到新版本未通过校验、订阅暂时不可用');
        reads = 0;
        eq((await request(url)).response.status, 503, '配置没变时仍应答 503');
        eq(reads, 0, '配置没变时跳过重新生成');
        env.store['aether.lock'] = JSON.stringify({ at: Math.floor(Date.now() / 1000), id: 'x' });
        env.sections.Rule = rules0;
        eq((await request(url)).response.status, 503, '其他任务持有锁时应答 503');
        ok(!JSON.parse(env.store['aether.redo'] || 'null'), '订阅请求拿不到锁时不留待重做标记');
        delete env.store['aether.lock'];
        env.sections['Proxy Group'] = groups0;
        eq((await request(url)).response.status, 200, '配置变化后重新生成并发布');
        ok(!JSON.parse(env.store['aether.state']).versionFail && !(await api('publish')).data.stale, '发布后清除未通过记录');
      } finally {
        G.$httpAPI = api0;
        G.$notification.post = post0;
        env.sections['Proxy Group'] = groups0;
        env.sections.Rule = rules0;
      }
    },
  ];

  let chain = Promise.resolve();
  steps.forEach((f, i) => { chain = chain.then(f).catch(e => { fail++; log('✗ 第 ' + (i + 1) + ' 步异常：' + ((e && e.stack) || e)); }); });
  // jsc 的异步测试必须显式报告完成，否则进程以非零状态退出。
  if (!isNode) asyncTestStart(1);
  chain.then(() => {
    log((fail ? '❌ ' : '✅ ') + pass + ' 项通过，' + fail + ' 项失败');
    if (isNode && fail) process.exitCode = 1;
    if (!isNode && !fail) asyncTestPassed();
  });
})();
