/** 测试用的统一导出（构建产物中挂在 globalThis.__AetherCore 上，供 tests/ 下的测试脚本调用）。 */
import { VERSION } from './version.js';
import * as text from './util/text.js';
import * as parse from './surge/parse.js';
import * as model from './surge/model.js';
import * as surge from './targets/surge.js';
import * as mihomo from './targets/mihomo.js';
import * as yaml from './util/yaml.js';
import * as check from './core/check.js';
import * as qr from './util/qr.js';
import * as env from './runtime/env.js';
import * as args from './runtime/args.js';
import * as settings from './runtime/settings.js';
import * as subs from './subscriptions/index.js';
import * as publish from './export/publish.js';
import * as otp from './auth/otp.js';
import { parseSubscription } from './nodes/parse/index.js';

export function api(extra) {
  return Object.assign({ VERSION, parseSubscription }, text, parse, model, surge, mihomo, yaml, check, qr, env, args, settings, subs, publish, otp, extra);
}
