/** 通用订阅：Base64 编码的节点链接列表，只包含节点。 */
import { encodeBase64 } from '../util/base64.js';
import { nodeToUniversal } from '../nodes/produce/universal.js';
import { convertNode, exportNodes } from './common.js';

const ID = 'universal';

/** 生成通用订阅。返回 {text, nodeCount}。 */
export function buildUniversal(model, opts = {}) {
  const { exported, outs } = exportNodes(model, opts, ID, (p, ov) => convertNode(p, ov, nodeToUniversal));
  return { text: encodeBase64(Array.from(exported, n => outs.get(n)).join('\n')), nodeCount: exported.size };
}

/** 发布前检查：节点链接逐条生成，没有需要回读的结构。 */
export const check = () => [];
