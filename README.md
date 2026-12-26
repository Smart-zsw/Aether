<p align="center">
  <img src="assets/icon.png" alt="Aether" width="112">
</p>

<h1 align="center">Aether</h1>

<p align="center">专为 Surge 打造的订阅管理工具</p>

<p align="center">
  <a href="https://github.com/Smart-zsw/Aether/actions/workflows/ci.yml"><img src="https://github.com/Smart-zsw/Aether/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-blue.svg" alt="License: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/Surge%20for%20Mac-6.12%2B-4352d9.svg" alt="Surge for Mac 6.12+">
</p>

<p align="center">
  <a href="#快速开始">快速开始</a> | <a href="#功能">功能</a> | <a href="#支持的协议与客户端">支持的协议与客户端</a> | <a href="#工作原理">工作原理</a> | <a href="#安全">安全</a> | <a href="#开发">开发</a>
</p>

---

Aether 是一个 Surge 模块，运行在 Mac 版 Surge 的脚本引擎里，不需要服务器、Docker 或其他程序。它以 Surge 为中心：

- **向内**：下载各机场的订阅，统一处理后写进 Surge 当前配置的 `[Proxy]`，和手动添加的节点一样被策略组引用。
- **向外**：以这份 Surge 配置为唯一来源，转换出其他客户端的配置并提供订阅地址。各设备得到的节点、策略组和规则与本机 Surge 一致。

策略组和规则只在 Surge 里维护，改一处，所有设备跟着更新。

## 功能

- **订阅**：填入地址即可，自动识别格式；默认依次以常见客户端的身份下载，并记住成功的那一种；读取流量与到期时间（响应头、信息条目与 Surge 写法订阅的订阅信息面板），也可手动填写；客户端中显示的流量为已启用订阅的合计（到期取有截止日期的订阅中最晚的一个），启用、停用或删除订阅后客户端下次更新即同步，有订阅的总量或用量未知时显示为 0；订阅附带的节点专用解析（机场为节点服务器指定的别名与 DNS）随节点写入 Surge，可按订阅关闭；自动更新的时间可以自定义（cron 表达式），单个订阅可跟随全局、单独设置时间或关闭；下载失败时保留上次的节点。
- **节点处理**：两级规则（各机场、全局），提供筛选、重命名、旗帜、排序、重名处理、快捷设置与自定义脚本；根据中英文名称、常用简称和旗帜识别地区（地区名称来自运行环境的 Intl）；可拖动排序、停用，编辑时实时预览每一步的结果。默认的三条全局规则（筛选信息条目、添加机场标识、重名处理）都可修改、停用或删除。
- **分发**：生成 Surge、Clash、Stash、Shadowrocket、Quantumult X、Loon、Surfboard 的配置与通用订阅；发布前逐个客户端读回输出，校验语法、名称引用、规则类型与规则集地址，以及节点数量变化，未通过时保留当前版本并发送通知；需要较新客户端版本的特性按版本自动启用，每个版本区间都单独校验；支持回滚、强制发布与导出报告。
- **管理页**：浅色与深色主题，适配手机；总览以流向图展示从机场到各客户端的状态；`⌘K`（`Ctrl+K`）搜索页面、操作、订阅与节点；可开启公网入口，支持两步验证。

## 支持的协议与客户端

**订阅格式**：Clash YAML、Base64、节点链接（ss、ssr、vmess、vless、trojan、hysteria、hysteria2、tuic、wireguard、anytls、socks、http）、Surge / Loon / Quantumult X 节点写法、sing-box JSON，可混在同一份订阅中；无法识别的行会逐行列出原因。

**协议**：节点先写入 Surge，其他客户端再从 Surge 配置导出，因此 Surge 不支持的协议不会分发到任何客户端。

| 协议 | Surge | Clash | Stash | Shadowrocket | Quantumult X | Loon | Surfboard | 通用订阅 |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| Shadowsocks、VMess、VLESS、Trojan、AnyTLS | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Hysteria2 | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| TUIC | ✅ | ✅ | ✅ | ✅ | — | — | ✅（仅 v5） | ✅ |
| SOCKS5、HTTP(S) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| Snell | ✅ | ✅ | ✅ | ✅ | — | — | ✅ | — |
| TrustTunnel | ✅ | ✅ | ✅ | — | — | — | — | — |
| SSH（密码认证） | ✅ | 🔑 | 🔑 | — | — | — | — | — |
| ShadowsocksR、Hysteria、WireGuard | — | — | — | — | — | — | — | — |

- Shadowsocks 限 Surge 支持的加密方式与插件（obfs、Shadow TLS）；VLESS 支持 REALITY，Trojan 不支持。REALITY 的 ML-DSA-65 签名验证（链接中的 `pqv`）只有 Surge 与通用订阅保留，其他客户端不校验签名，列入导出报告。各客户端不支持的传输方式与参数（如 Quantumult X 的 gRPC、Loon 3.5.3 的 XHTTP）列入导出报告。
- Quantumult X 1.9.0 起支持 Hysteria2，更早的版本拉取时不包含 Hysteria2 节点；Hysteria2 的端口跳跃无法写入 Shadowrocket 配置，只使用主端口。
- Surge 列为写入本机配置；托管配置不包含 TrustTunnel（Surge iOS 不支持），SSH 节点同样需要 🔑。带 `client-random-prefix` 的 TrustTunnel 节点需要 Surge Mac 6.13 起才写入本机配置，不导出到 Clash 与 Stash（不带前缀无法连接）。使用 Surge 密钥库私钥认证的 SSH 节点只导出到 Surge 托管配置。
- 本机手动配置的 WireGuard 节点（带 `[WireGuard]` 段）开启 🔑 后导出到 Surge 托管配置与 Surfboard，段中只作用于本机的 `peer-passthrough-ports` 不导出。段中用 `private-key-keystore-name` 引用私钥时，私钥在配置的 `[Keystore]` 中的，导出时直接写入私钥；私钥保存在设备钥匙串中的节点不导出。
- 🔑：需在设置中开启「导出含私钥的节点」。

**客户端**：

| 客户端 | 订阅内容 | 状态 |
|---|---|---|
| Surge（Mac / iOS） | 托管配置：节点、策略组、规则 | ✅ |
| Clash Verge Rev、Mihomo Party、FlClash、OpenClash 等 mihomo 内核客户端 | 完整配置：节点、策略组、规则 | ✅ |
| Stash | 托管配置：节点、策略组、规则 | ✅ |
| Shadowrocket | 配置文件：节点、策略组、规则 | ✅ |
| Quantumult X | 主配置（策略组、DNS 与部分规则）＋节点资源＋规则资源 | ✅ |
| Loon | 托管配置：节点、策略组、规则 | ✅ |
| Surfboard（Android） | 托管配置：节点、策略组、规则 | ✅ |
| 通用订阅（只需要节点的客户端） | Base64 编码的节点链接 | ✅ |
| sing-box 等 | 各自的完整配置 | 🚧 计划中 |

- **Quantumult X**：无法在配置中指定自动更新地址，主配置需导入一次。第一个规则集之前的规则与 final 在主配置中，节点与其余规则为远程资源，随 Surge 自动更新；策略组有变化或 Quantumult X 升级后需重新下载主配置。它默认开启「分流匹配优化」，按规则类型而不是书写顺序匹配，需要与 Surge 一致时在设置中关闭。
- **Loon、Shadowrocket**：会把域名规则排在 IP 规则之前匹配；Aether 按原顺序写出规则，无法改变这一行为。
- 与客户端内置策略同名的策略组会加后缀改名（如 Shadowrocket 与 Quantumult X 中的 `Proxy` 改为 `Proxy 组`），规则中的引用同步改写。

## 快速开始

**准备**

- Surge for Mac 6.12 或更高版本；
- `[General]` 的 `http-listen` 监听局域网地址且不开启认证，例如 `0.0.0.0:6152`；
- 供其他设备使用时：一个外网可访问的域名，以及负责 HTTPS 的反向代理（Nginx、Caddy、Lucky 等）。

**1. 安装模块**：Surge →「模块」→「从 URL 安装模块…」，用以下地址安装一次即可，它始终指向最新发布的版本：

```
https://github.com/Smart-zsw/Aether/releases/latest/download/Aether.sgmodule
```

**2. 填写参数**：在模块列表中右键点击 Aether →「编辑参数」，保存后立即生效。

| 参数 | 说明 | 默认值 |
|---|---|---|
| `host` | 订阅域名，不含协议与端口，例如 `sub.example.com` | — |
| `port` | 其他设备访问时使用的 HTTPS 端口 | `8443` |
| `admin_key` | 管理密钥，至少 16 位字母或数字 | — |

管理密钥未填写或不符合要求时，Aether 会发送通知，并附一个随机生成的密钥。

**3. 配置反向代理**（供其他设备使用时）：将 `https://<host>:<port>` 转发到 `http://<Mac 的局域网地址>:6152`。

- 只转发 Host 为订阅域名的请求，并保留原始 `Host`；
- 用真实来源覆盖 `X-Real-IP`（如 nginx 的 `proxy_set_header X-Real-IP $remote_addr;`），限速与登录锁定按此地址计算。

**4. 添加机场订阅**：在本机浏览器打开 `http://aether.surge/aether/<admin_key>/`，在「机场订阅」中添加，支持批量添加。节点随即写入 `[Proxy]`。

添加或编辑时可选填「机场官网」。保存后，点击订阅卡片或详情页的「官网」可在新标签页打开，清空后入口隐藏。批量添加时可用 `名称 | 订阅地址 | 机场官网`，最后一项可省略。官网地址会在管理页完整显示，请勿填入带令牌的订阅链接。

**5. 设置策略组和规则**：在 Surge 中完成。没有自己的规则时，可以在总览的「开始使用」中一键安装配套的 [surge-rules](https://github.com/Smart-zsw/surge-rules)，由 Surge 自动更新：安装时只勾选 `[Proxy Group]` 与 `[Rule]`，不勾选 `[Proxy]`，否则节点无法写入；切换到新配置后再添加订阅，已经添加过的更新一次。

自己编写时，用 `include-all-proxies=true` 引入节点，再用 `policy-regex-filter` 按名称筛选：

```ini
[Proxy Group]
节点选择 = select, 香港节点, 日本节点, Nebula, DIRECT
香港节点 = url-test, include-all-proxies=true, policy-regex-filter=香港|HK
日本节点 = url-test, include-all-proxies=true, policy-regex-filter=日本|JP
Nebula = select, include-all-proxies=true, policy-regex-filter=^Nebula \|

[Rule]
DOMAIN-SET,https://example.com/rules/netflix.list,节点选择,update-interval=86400
GEOIP,CN,DIRECT
FINAL,节点选择,dns-failed
```

规则可自行编写，也可引用他人维护的 Surge 格式规则集，例如 [surge-rules](https://github.com/Smart-zsw/surge-rules)、[SukkaW/Surge](https://github.com/SukkaW/Surge)。

**6. 在其他设备上订阅**：在「客户端订阅」中复制地址，或扫码、一键导入。Surge、Surfboard 每 24 小时更新；Clash 类客户端按响应头每 24 小时更新；Stash 也会收到同样的响应头，但官方未说明是否遵循，更新间隔以 Stash 中的设置为准；Loon、Shadowrocket 的更新间隔在客户端中设置；Quantumult X 的节点与规则资源每 24 小时更新，主配置需手动重新下载。地址泄露时点击「更换地址」，旧地址立即失效。

**7. 远程管理**（可选）：在「设置」中开启公网管理入口（默认关闭），入口路径可自定义或随机生成。用 `https://<host>:<port>/aether/<入口路径>/` 与管理密钥登录，建议同时开启两步验证。

**更新**：脚本由 Surge 每 24 小时自动更新到最新发布的版本，也可以在 Surge 的外部资源中手动更新。脚本换版本后，第一次被请求或触发时按新版本重新生成全部配置；新版本生成的内容未通过校验时，订阅暂时返回 503，Aether 会发送通知，修正配置或在管理页强制发布后恢复。模块本身需要更新时（少见），Aether 会发送通知，并在管理页总览中提示，在 Surge 的「模块」中更新即可。

**卸载**：先在管理页删除所有机场订阅（写入 `[Proxy]` 的节点与 `[Host]` 的专用解析随之移除），再在 Surge 中删除模块。

## 工作原理

```
机场订阅 ── 下载解析 → 各机场的规则 → 全局规则 ──▶ Surge 当前配置 [Proxy]
                                                        │
                                配置重载 / 引擎启动 / 定时任务
                                                        ▼
                       转换 → 校验 → 发布（各客户端配置与通用订阅）
                                                        │
              http-request 脚本在 Surge 的 HTTP 代理端口上应答订阅请求
                                                        ▲
                               反向代理（HTTPS，例如 Nginx、Caddy、Lucky）
                                                        ▲
                                       其他设备与客户端定期拉取
```

- **处理顺序**：下载解析 → 该机场的规则（作用于机场原名）→ 全局规则（作用于合并后的列表）→ 重名自动加序号 → 生成 Surge 写法写入 `[Proxy]`。
- **节点专用解析**：有的机场要求第三方客户端使用它的专用 DNS：Surge 写法的订阅在 `[Host]` 中把节点服务器域名映射为带用户标识的别名，再由订阅自己的加密 DNS 解析。Aether 从 Surge 写法订阅的 `[Host]`（别名没有 `server:` 时补上订阅的 `encrypted-dns-server`，没有时用 `dns-server`），以及 Clash 写法订阅的 `hosts` 与 `proxy-server-nameserver-policy` / `nameserver-policy` 中，取出按域名指定给本订阅节点服务器的条目（不按域名区分的全局 DNS 不取），只把最终写进 `[Proxy]` 的节点所用的域名写在本机 `[Host]` 中用户条目之后，如 `node1.node.example.net = uid123.dns.example.org, server:https://dns.doh.example.org/dns-query`。这些映射也会影响 Surge 对同一域名的其他查询，不会更改全局 DNS。与用户已有条目同键时以用户的为准，订阅详情中列出写入与跳过的条目；删除、停用订阅或关闭它的专用解析时一并移除。导出时 Surge 托管配置中别名带 `server:` 的条目写成新旧两行，低于 iOS 5.23 / Mac 6.10 的版本只写别名；Loon 写成 `别名, server="…"`；Clash、Stash、Quantumult X、Surfboard 与 Shadowrocket 解析节点域名时不跟随这种别名，或不能为别名指定 DNS，因此节点地址直接写成别名（SNI 与 WebSocket Host 仍为原域名），专用 DNS 指定给别名：Clash 与 Stash 写在 `proxy-server-nameserver-policy`（Stash 5.1 起支持），Quantumult X 写在 `[dns]`，Surfboard 与 Shadowrocket 在 `[Host]` 中写成 `别名 = server:…`，只取第一个服务器（Shadowrocket 没有官方手册，按域名使用加密 DNS 未经确认）。通用订阅只有节点链接，不能携带专用 DNS。
- **订阅更新**：默认每天 1:00 更新；网络错误重试一次；下载失败或只返回提示信息时保留上次的节点。更新时间先看订阅自身的设置，设为「跟随全局」（新建订阅的默认）时按「设置」中的「订阅默认自动更新」。链接只在短时间内有效、或要在机场网站上操作后才生效的机场，可以关闭自动更新，改为手动更新。
- **更新时间**：5 段 cron 表达式（分 时 日 月 周），如 `30 7,19 * * *` 为每天 7:30 与 19:30，按运行 Surge 的设备时间执行。日期与星期只能限定一个，每小时最多 10 次。默认的 1:00 由模块中的定时任务执行；其他时间在保存时写入 Surge 当前配置的 `[Script]` 段（以「Aether 订阅更新」开头，由 Aether 维护，不导出给其他设备），切换配置后自动补写。到点时设备关机或 Surge 没有运行，则等下一个更新时间。
- **每日检查**：每天 1:00 还会检查配置、规则集与外部策略组，有变化、或上次有内容未能下载时重新生成。
- **按客户端版本启用**：需要较新客户端版本的特性（Surge iOS 6.1 / Mac 6.13 起的 TLS 指纹、ECH 与 REALITY ML-DSA-65 验证、Quantumult X 1.9.0 起的 Hysteria2、较新 mihomo 内核才支持的协议与参数）只提供给版本够的客户端，客户端升级后下次更新配置即生效；Quantumult X 升级后需重新下载主配置。Surge 托管配置中，用到这些参数的订阅节点写成新旧两行，以 `#!REQUIREMENT` 由各台 Surge 自行选用，旧版本去掉这些参数照常连接；其他客户端按拉取时 User-Agent 中的版本提供，识别不出版本时 Quantumult X 按旧版本处理，Clash 按最新内核处理（Clash 配置首部注释写有所需的最低内核版本）。也可以在订阅地址后加 `?client=<客户端>/<版本号>` 指定版本，如 `?client=quantumult-x/1.9.0`、`?client=clash/1.19.34`：参数优先于 User-Agent，版本号只含数字和点，无效时忽略；Quantumult X 主配置引用的节点与规则资源地址会带上同一个参数。Surge 由客户端自行判断版本，不需要这个参数。发布前对每个版本区间分别校验；用到的特性与门槛显示在发布页，「客户端订阅」中可看到最近一次拉取的客户端版本，以及版本来自地址参数还是自动识别。
- **输出**：地址为 `https://<host>:<port>/aether/<令牌>/<客户端>/Aether.<扩展名>`，例如 `surge/Aether.conf`、`clash/Aether.yaml`，完整地址见管理页「客户端订阅」。
- **规则集**：客户端能直接读取的规则集原样分发原地址；需要转换时（Quantumult X 的全部规则集、Loon 与 Stash 的 DOMAIN-SET、含客户端不支持条目的规则集等）由 Aether 按客户端格式转换后提供，内容与本机 Surge 当前使用的一致。Clash 配置把规则集按类别转换后直接写入配置。
- **远程引用**：用 `#!include` 引用的段按展开后的内容导出，其他设备无需访问被引用的地址。
- **不导出的内容**：Surge 独有的规则类型、仅支持 macOS 的策略类型与本地文件（列入导出报告），以及其他模块注入的内容。重写、脚本与 MITM 只导出到 Surge 与 Shadowrocket；其他客户端不支持或写法不同，列入导出报告。

## 安全

- **订阅**：令牌为唯一凭据，常数时间比较；同一来源连续失败会被限速。令牌错误但路径为订阅文件或规则集地址的请求不计入失败次数，更换地址后，已导入旧地址的客户端继续拉取也不会让所在来源被限速。订阅域名上只应答订阅文件、规则集与公网管理入口，其他明文请求由模块规则拒绝。
- **本机入口**：仅在虚拟主机名 `aether.surge` 上提供，路径含管理密钥；不接受经反向代理转发的请求，写操作须同源，密钥错误过多时暂时拒绝。Surge 不向脚本提供请求来源，能使用这台 Mac 代理端口的设备都可访问本机入口，因此代理端口应只对信任的局域网开放。
- **公网入口**：默认关闭；仅经 HTTPS 访问，使用管理密钥登录，可开启两步验证（TOTP，验证码不可重复使用）；入口路径可随时更换，关闭后返回 404 并注销所有公网会话。
- **会话**：256 位随机令牌，存于带 `__Host-` 前缀、`Secure`、`HttpOnly`、`SameSite=Strict` 的 Cookie，服务端只保存 SHA-256 摘要；空闲 2 小时或登录 12 小时后失效；管理密钥变更或开关两步验证后，此前的会话失效（执行该操作的会话除外）。
- **登录限制**：同一来源 15 分钟内失败 5 次锁定 15 分钟；所有来源 15 分钟内累计失败 20 次暂停全部登录 15 分钟；登录成功与触发锁定时发送通知。
- **写接口**：只接受 `Content-Type: application/json` 的 POST，并校验 Origin 与 `Sec-Fetch-Site`；公网入口另外校验 CSRF 令牌。
- **自定义脚本**：可执行任意代码，只能在本机管理页添加或修改，公网会话只能使用已保存的脚本。
- **页面**：不引用外部资源，没有内联脚本与样式；内容安全策略只允许同源的脚本与样式，并启用禁止嵌入框架等安全响应头，公网入口另启用 HSTS。

## 开发

源码位于 `src/`：脚本入口为 `src/main.js`，管理页前端（Preact）位于 `src/web/`，两者构建为单个 `dist/Aether.js`。需要 Node.js 26.14 或更高版本，依赖锁定精确版本。

```bash
npm ci --ignore-scripts   # 安装依赖
npm test                  # 构建，并运行单元测试、配置转换测试与运行时测试
npm run dev               # 本地预览管理页（Surge 替身环境与示例数据），访问 http://localhost:5173
```

测试位于 `tests/`：`tests/unit/` 为单元测试（`node --test`），`tests/run.cjs` 为配置转换测试，`tests/runtime.cjs` 为运行时测试。运行时测试也可以用 macOS 自带的 JavaScriptCore 运行：

```bash
/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc tests/runtime.cjs
```

发版时 Release 附件必须包含 `Aether.sgmodule` 与 `dist/Aether.js`：模块与其中的脚本都从 `releases/latest/download/` 下载。发版前可在 Mac 上运行 `scripts/release-check.sh`，它构建并生成样例，在 JavaScriptCore 下运行配置转换与运行时测试，并用 Surge 自带的 `surge-cli --check` 校验 Surge 托管配置；设置了 `MIHOMO`（mihomo 可执行文件）与 `MIHOMO_DIR`（含 GeoIP、ASN 数据库的目录）时，另用 `mihomo -t` 校验两份 Clash 样例。

## 致谢

- [Preact](https://preactjs.com)（MIT）：管理页前端框架；
- [Lucide](https://lucide.dev)（ISC）：管理页图标；
- [GitHub Octicons](https://github.com/primer/octicons)（MIT）：仓库入口的 GitHub 标志；
- [country-flag-emoji-polyfill](https://github.com/talkjs/country-flag-emoji-polyfill)（MIT）与 [Twemoji](https://github.com/twitter/twemoji)（CC-BY 4.0）：在不显示国旗 emoji 的系统上显示国旗。

Surge 及各客户端的图标归各自权利人所有，仅用于标识对应的客户端。

## 许可证

[AGPL-3.0](LICENSE)
