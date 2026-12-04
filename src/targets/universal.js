/** 通用订阅：Base64 编码的节点链接列表，只包含节点。 */
import { decodeBase64, encodeBase64 } from '../util/base64.js';
import { parseSubscription } from '../nodes/parse/index.js';
import { nodeToUniversal } from '../nodes/produce/universal.js';
import { convertNode, exportNodes } from './common.js';
import { UNREADABLE, controlChars, issues, lineNo } from './readback.js';

const ID = 'universal';

/** 生成通用订阅。返回 {text, nodeCount}。 */
export function buildUniversal(model, opts = {}) {
  const { exported, outs } = exportNodes(model, opts, ID, (p, ov) => convertNode(p, ov, nodeToUniversal));
  return { text: encodeBase64(Array.from(exported, n => outs.get(n)).join('\n')), nodeCount: exported.size };
}

/** 发布前检查：Base64 能解码（且与重新编码的结果一致），解码后的每一行都能作为订阅读回一个节点，节点数与生成时一致。 */
export function check(out) {
  const text = decodeBase64(out.text);
  if (text == null || encodeBase64(text) !== out.text) return ['Base64 无法解码'];
  const bad = issues();
  controlChars(text, bad);
  const rows = text ? text.split('\n') : [];
  rows.forEach((ln, i) => {
    const r = parseSubscription(ln);
    if (r.nodes.length !== 1 || r.errors.length) bad.add(UNREADABLE, lineNo(i + 1));
  });
  const reasons = bad.list();
  if (rows.length !== out.nodeCount) reasons.push('回读校验失败：节点数不一致');
  return reasons;
}
