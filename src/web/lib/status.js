/** 多个页面共用的状态文案。 */
import { ago } from './format.js';

/** 发布状态（接口中的 publish.state）→ [提示级别, 文案]。 */
export const PUBLISH_STATE = { ok: ['ok', '已发布'], failing: ['bad', '未通过校验'], busy: ['warn', '正在生成'], none: ['bad', '尚未发布'] };

/** 客户端最近一次拉取订阅的描述，有客户端版本时一并写出并注明来源（地址参数或自动识别）；t 为接口中的客户端条目。 */
export const pullText = t => t.pull
  ? '最近一次拉取：' + (t.pull.client ? t.pull.client + (t.pull.pinned ? '（地址参数指定）' : '（自动识别）') + '，' : '') + ago(t.pull.at)
  : '还没有客户端拉取过';

/** 订阅的更新方式：最终是否每日自动更新，跟随全局默认时注明；s 为接口中的订阅摘要。 */
export const autoUpdateText = s => (s.autoUpdate ? '每天 1:00 自动更新' : '手动更新') + (s.autoUpdateSetting == null ? '（跟随全局）' : '');
