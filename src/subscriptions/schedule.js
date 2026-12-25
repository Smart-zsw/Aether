/**
 * 自定义的订阅更新时间：写入当前配置的 [Script] 段，由 Surge 按时执行。模块自带的定时任务固定在 DEFAULT_CRON，
 * 用默认时间的订阅由它更新，不需要写入。每个不同的时间写一条，执行时更新使用这个时间的全部订阅（见 main.js）。
 * 只在设置变化、启动与配置重载（包括切换配置）时核对，内容一致时不写入。
 */
import { K, logEvent, sread } from '../runtime/env.js';
import { DEFAULT_CRON } from '../shared/cron.js';
import { SCRIPT_URL } from '../version.js';
import { lines } from '../util/text.js';
import { appendLines, cronOf, loadSubs, postSection, readSection, retryOnConflict, saveSyncState } from './index.js';

const NAME = 'Aether 订阅更新 ';

/** 是否为 Aether 写入 [Script] 的一行。按内容识别，切换到别的配置再切回来也认得出。 */
export const isScheduleLine = ln => ln.startsWith(NAME) && ln.includes(',argument="update=');

const scheduleLine = (cron, i) => NAME + (i + 1) + ' = type=cron,cronexp="' + cron + '",script-path=' + SCRIPT_URL + ',timeout=300,argument="update=' + encodeURIComponent(cron) + '"';

/** 使 [Script] 中的定时任务与已启用订阅的更新时间一致。返回失败原因，成功时为空；原因同时保存，供总览提示。 */
export async function syncSchedules() {
  let scheduleError = '';
  try {
    await retryOnConflict(writeSchedules);
  } catch (e) {
    scheduleError = String((e && e.message) || e);
    if ((sread(K.subState) || {}).scheduleError !== scheduleError) logEvent('error', '订阅', '更新时间写入 Surge 配置失败：' + scheduleError);
  }
  saveSyncState({ scheduleError });
  return scheduleError;
}

async function writeSchedules() {
  const cur = await readSection('Script');
  const crons = new Set(loadSubs().filter(s => s.enabled !== false).map(cronOf).filter(c => c && c !== DEFAULT_CRON));
  const add = Array.from(crons).sort().map(scheduleLine);
  const all = lines(cur.content);
  if (all.filter(isScheduleLine).join('\n') === add.join('\n')) return;
  await postSection('Script', cur, appendLines(all.filter(ln => !isScheduleLine(ln)), add));
  logEvent('info', '订阅', add.length ? '更新时间已写入 Surge 配置：' + add.length + ' 条' : '已从 Surge 配置中移除更新时间');
}
