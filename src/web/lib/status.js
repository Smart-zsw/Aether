/** 多个页面共用的状态文案。 */
import { ago } from './format.js';

/** 发布状态（接口中的 publish.state）→ [提示级别, 文案]。 */
export const PUBLISH_STATE = { ok: ['ok', '已发布'], failing: ['bad', '未通过校验'], busy: ['warn', '正在生成'], none: ['bad', '尚未发布'] };

/** 客户端最近一次拉取订阅的描述；t 为接口中的客户端条目。 */
export const pullText = t => t.pull ? '最近一次拉取：' + ago(t.pull.at) : '还没有客户端拉取过';
