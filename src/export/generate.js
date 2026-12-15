/**
 * 一次完整生成：建立 Surge 配置模型，按客户端注册表逐个生成各客户端的内容（可带版本区间标记，见 gates.js），
 * 再做发布前自检，最后把需要在发布前渲染的正文渲染好（纯函数，便于测试）。
 */
import { buildModel } from '../surge/model.js';
import { TARGETS } from '../targets/registry.js';
import { buildSurge, check as checkSurge, render as renderSurge } from '../targets/surge.js';
import { buildClash, check as checkClash } from '../targets/clash.js';
import { buildStash, check as checkStash } from '../targets/stash.js';
import { buildShadowrocket, check as checkShadowrocket } from '../targets/shadowrocket.js';
import { buildQuantumultX, check as checkQuantumultX } from '../targets/quantumult-x.js';
import { buildLoon, check as checkLoon } from '../targets/loon.js';
import { buildSurfboard, check as checkSurfboard } from '../targets/surfboard.js';
import { buildUniversal, check as checkUniversal } from '../targets/universal.js';
import { selfCheck } from './check.js';

/**
 * 各客户端模块的生成函数 build 与发布前检查 check，键与注册表（registry.js）中非附属项的 id 一一对应，附属文件由所属客户端一并生成。
 * render 在自检之后把正文渲染成发布的写法（Surge 为 REQUIREMENT 写法）；没有 render 的保留版本区间标记，应答时按客户端的版本渲染（见 serve.js）。
 * 注册表不引用客户端模块：客户端模块会从注册表读取文件路径（如 quantumult-x.js），互相引用会形成循环依赖。
 */
const BUILDERS = {
  surge: { build: buildSurge, check: checkSurge, render: renderSurge },
  clash: { build: buildClash, check: checkClash },
  stash: { build: buildStash, check: checkStash },
  shadowrocket: { build: buildShadowrocket, check: checkShadowrocket },
  'quantumult-x': { build: buildQuantumultX, check: checkQuantumultX },
  loon: { build: buildLoon, check: checkLoon },
  surfboard: { build: buildSurfboard, check: checkSurfboard },
  universal: { build: buildUniversal, check: checkUniversal },
};

/**
 * opts：{prev（上一版的计数）, exportSecrets（导出含私钥的节点）, nodeOverrides（订阅写入的节点：名称 → 保存的节点对象）}。
 * 返回 {model, outputs: {id → 生成结果}, check: {ok, reasons}}；导出报告在 model.report。
 */
export function generate(input, opts = {}) {
  const model = buildModel(input);
  const outputs = {}, checks = {};
  for (const t of TARGETS) {
    if (t.aux) continue;
    outputs[t.id] = BUILDERS[t.id].build(model, opts);
    checks[t.id] = BUILDERS[t.id].check;
  }
  const check = selfCheck(model, outputs, checks, opts.prev);
  for (const [id, b] of Object.entries(BUILDERS)) if (b.render) outputs[id] = Object.assign({}, outputs[id], { text: b.render(outputs[id].text) });
  return { model, outputs, check };
}
