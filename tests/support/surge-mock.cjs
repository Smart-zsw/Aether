/* Surge 脚本环境替身：为 $persistentStore、$httpAPI、$httpClient、$notification、$done 等提供内存实现，
 * 并模拟 http-request、cron、event 三类脚本调用。供 tests/runtime.cjs、tests/unit/regressions.test.js 与 scripts/dev/server.mjs 共用；
 * 在 Node（require）与 JavaScriptCore（load 后读取 globalThis.AetherSurgeMock）中均可使用。
 *
 * opts：
 *   sections    配置各段内容 {段名: 文本}
 *   groups      (env) => 策略组成员 {组名: [{name, isGroup}]}，模拟 /v1/policy_groups
 *   resources   下载内容 {url: 文本 | {status, headers, body} | null（超时）| (请求) => 前述之一}，可在运行中修改 env.resources
 *   argument    模块参数字符串
 *   environment $environment
 *   echo        (文本) => void，脚本每输出一行日志时调用
 */
(function (root) {
  function createSurgeMock(opts) {
    const G = globalThis;
    const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const env = {
      store: {}, httpGets: [], done: null,
      revision: 1, sections: Object.assign({}, opts.sections), resources: Object.assign({}, opts.resources),
    };
    const names = () => Object.keys(env.sections);
    // 与 Surge 一致：每段有各自的 revision，只在这一段的内容变化时改变
    const revisionOf = n => n + ':' + (hasOwn(env.sections, n) ? env.sections[n] : '');
    let flip = false;
    const reorder = v => Array.isArray(v) ? v.map(reorder) : v && typeof v === 'object'
      ? Object.fromEntries((flip ? Object.keys(v).reverse() : Object.keys(v)).map(k => [k, reorder(v[k])])) : v;
    const shuffled = v => { flip = !flip; return reorder(v); };
    G.$persistentStore = {
      read: k => (hasOwn(env.store, k) ? env.store[k] : null),
      write: (v, k) => { if (v == null) delete env.store[k]; else env.store[k] = String(v); return true; },
    };
    G.$notification = { post: () => {} };
    G.$surge = { logbook: () => {} };
    G.$environment = opts.environment || { 'surge-build': '9999', 'surge-version': '6.12.0', system: 'macOS' };
    G.$httpAPI = (method, path, body, cb) => {
      if (path === '/v1/profiles/sections') return cb({ sections: names().map(n => ({ section: n, lines: String(env.sections[n]).split('\n').length, revision: revisionOf(n), editable: true, exists: true })) });
      // 与 Surge 一致：配置中没有的段返回空内容，exists 为 false
      if (path === '/v1/profiles/section' && method === 'GET') return cb({ content: hasOwn(env.sections, body.name) ? env.sections[body.name] : '', exists: hasOwn(env.sections, body.name), revision: revisionOf(body.name) });
      if (path === '/v1/profiles/section' && method === 'POST') {
        if (body.revision != null && body.revision !== revisionOf(body.name)) return cb({ error: 'revision mismatch' });
        const changed = env.sections[body.name] !== body.content;
        env.sections[body.name] = body.content;
        if (changed) env.revision++;
        return cb({ section: body.name, changed, revision: revisionOf(body.name) });
      }
      // 与 Surge 一致：每次应答的策略组与成员字段的顺序不固定
      if (path === '/v1/policy_groups') return cb(shuffled(opts.groups ? opts.groups(env) : {}));
      if (path === '/v1/external_resources') return cb({ defines: [] });
      cb(null);
    };
    G.$httpClient = {
      get: (o, cb) => {
        env.httpGets.push(o);
        if (!hasOwn(env.resources, o.url)) return cb(null, { status: 404, headers: {} }, '');
        let r = env.resources[o.url];
        if (typeof r === 'function') r = r(o);
        if (r == null) return cb('timeout');
        if (typeof r === 'string') return cb(null, { status: 200, headers: {} }, r);
        cb(null, { status: r.status || 200, headers: r.headers || {} }, r.body);
      },
    };
    G.console = { log: s => { if (opts.echo) opts.echo(String(s)); } };
    G.$done = x => { env.done = x === undefined ? null : x; };
    G.$argument = opts.argument;

    const core = () => G.__AetherCore;
    env.asCron = () => { G.$script = { type: 'cron' }; return core().main(); };
    /** 执行配置 [Script] 中的一条定时任务：只带这一行自己的参数。 */
    env.asLine = async line => {
      const m = /argument="([^"]*)"/.exec(line);
      G.$argument = m ? m[1] : undefined;
      try { await env.asCron(); } finally { G.$argument = opts.argument; }
    };
    env.asEvent = name => { G.$script = { type: 'event' }; G.$event = { name }; return core().main(); };
    /**
     * 模拟一次 http-request 脚本调用，返回 $done 的参数。
     * 经反向代理到达的请求带 X-Real-Ip（opt.ip 或默认值）；本机浏览器访问 aether.surge 不经反代，不带这个头。
     */
    env.request = (url, opt) => {
      opt = opt || {};
      G.$script = { type: 'http-request' };
      const m = /^http:\/\/([^/]+)/.exec(url);
      const viaProxy = m[1] !== 'aether.surge' || opt.ip;
      G.$request = {
        url, body: opt.body, method: opt.method || (opt.body != null ? 'POST' : 'GET'),
        headers: Object.assign({ Host: m[1], 'User-Agent': 'clash-verge/v2.5' }, viaProxy ? { 'X-Real-Ip': opt.ip || '203.0.113.5' } : {}, opt.headers || {}),
      };
      env.done = 'pending';
      return core().main().then(() => env.done);
    };
    return env;
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = createSurgeMock;
  root.AetherSurgeMock = createSurgeMock;
})(globalThis);
