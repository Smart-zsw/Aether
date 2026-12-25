/** 测试与开发服务器用的统一导出（构建产物中挂在 globalThis.__AetherCore 上，供 tests/ 下的测试脚本与 scripts/dev/server.mjs 调用）。 */
import * as parse from './surge/parse.js';
import * as registry from './targets/registry.js';
import * as clashNodes from './nodes/produce/clash.js';
import * as generate from './export/generate.js';
import * as env from './runtime/env.js';
import * as args from './runtime/args.js';
import * as subs from './subscriptions/index.js';
import * as schedule from './subscriptions/schedule.js';
import * as cron from './shared/cron.js';
import * as publish from './export/publish.js';
import * as otp from './auth/otp.js';
import { parseSubscription } from './nodes/parse/index.js';
import { surgeProxyToNode } from './nodes/parse/surge.js';
import { detectRegion } from './nodes/ops/regions.js';
import * as rules from './targets/rules.js';
import { renderFor } from './targets/gates.js';
import { VERSION } from './version.js';

export function api(extra) {
  return Object.assign({ parseSubscription, surgeProxyToNode, detectRegion, renderFor, VERSION }, parse, registry, clashNodes, rules, generate, env, args, subs, schedule, cron, publish, otp, extra);
}
