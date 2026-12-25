/** 多个页面共用的状态文案。 */
import { cronText } from '../../shared/cron.js';
import { ago } from './format.js';

/** 发布状态（接口中的 publish.state）→ [提示级别, 文案]。 */
export const PUBLISH_STATE = { ok: ['ok', '已发布'], failing: ['bad', '未通过校验'], busy: ['warn', '正在生成'], none: ['warn', '尚未发布'] };

/** 客户端最近一次拉取订阅的描述，有客户端版本时一并写出并注明来源（地址参数或自动识别）；t 为接口中的客户端条目。 */
export const pullText = t => t.pull
  ? '最近一次拉取：' + (t.pull.client ? t.pull.client + (t.pull.pinned ? '（地址参数指定）' : '（自动识别）') + '，' : '') + ago(t.pull.at)
  : '还没有客户端拉取过';

/** 订阅的更新方式：自动更新的时间或手动更新；s 为接口中的订阅摘要。 */
export const autoUpdateText = s => s.autoUpdate ? cronText(s.autoUpdate) + ' 自动更新' : '手动更新';

/** 订阅的状态 → [提示级别, 文案]；s 为接口中的订阅摘要。 */
export const subState = s => !s.enabled ? ['off', '已停用'] : s.error ? ['bad', '下载失败'] : !s.downloaded ? ['warn', '未下载'] : s.stale ? ['warn', '较久未更新'] : ['ok', '正常'];

/** 节点写入 Surge 的状态说明；p 为接口中的 pipeline。 */
export const writeText = p => p.error ? '写入失败' : p.skipped ? p.skipped + ' 个 Surge 不支持' : p.written ? '已写入 [Proxy]' : '还没有节点';
