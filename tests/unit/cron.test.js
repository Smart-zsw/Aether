/** 订阅更新时间的 cron 表达式：校验、接下来的执行时间与中文说明。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { cronText, nextRun, parseCron } from '../../src/shared/cron.js';

const runs = (expr, from, offset = 480, n = 3) => {
  const out = [];
  for (let t = Date.parse(from) / 1000; out.length < n;) out.push(new Date((t = nextRun(parseCron(expr), t, offset)) * 1000).toISOString().slice(0, 16));
  return out;
};

test('拒绝 Surge 不会报错却不执行或含义不明的写法', () => {
  for (const [expr, why] of [
    ['0 1 * *', /5 段/], ['0 0 1 * * *', /5 段/], ['60 1 * * *', /分钟.*0–59/], ['0 abc * * *', /小时.*无法识别/], ['5/10 1 * * *', /步长/],
    ['0 20-8 * * *', /从小到大/], ['*/0 1 * * *', /步长/], ['*/5 * * * *', /最多更新 10 次/], ['0 1 1 * mon', /只能限定一个/], ['0 1 30 2 *', /没有这个日期/],
    ['0 1,, * * *', /无法识别/], ['0 1 * * *",script-path=x', /无法识别|5 段/],
  ]) assert.throws(() => parseCron(expr), why, expr);
  assert.equal(parseCron('  0  8 * JAN-Mar MON-fri ').expr, '0 8 * jan-mar mon-fri');
});

test('执行时间按运行 Surge 的设备时区计算', () => {
  // 北京时间 12-26 00:30；同一时刻纽约为 12-25 11:30
  assert.deepEqual(runs('0 1 * * *', '2026-12-25T16:30:00Z'), ['2026-12-25T17:00', '2026-12-26T17:00', '2026-12-27T17:00']);
  assert.deepEqual(runs('0 1 * * *', '2026-12-25T16:30:00Z', -300, 1), ['2026-12-26T06:00']);
  // 正好在执行时刻时取下一次；跨年
  assert.deepEqual(runs('30 7,19 * * *', '2026-12-31T11:30:00Z', 480, 2), ['2026-12-31T23:30', '2027-01-01T11:30']);
});

test('星期 0 与 7 都是周日，闰日跨越多年', () => {
  assert.deepEqual(runs('0 8 * * 7', '2026-12-25T00:00:00Z', 0, 1), ['2026-12-27T08:00']);
  assert.deepEqual(runs('0 8 * * 0', '2026-12-25T00:00:00Z', 0, 1), ['2026-12-27T08:00']);
  assert.deepEqual(runs('0 0 * * 5-7', '2026-12-25T12:00:00Z', 0, 3), ['2026-12-26T00:00', '2026-12-27T00:00', '2027-01-01T00:00']);
  assert.deepEqual(runs('0 0 29 2 *', '2026-12-25T00:00:00Z', 0, 2), ['2028-02-29T00:00', '2032-02-29T00:00']);
});

test('中文说明与实际执行时间一致，不便概括时返回表达式', () => {
  for (const [expr, text] of [
    ['30 7,19 * * *', '每天 7:30、19:30'], ['0 */6 * * *', '每 6 小时'], ['0 */2 * * *', '每 2 小时'], ['0 */12 * * *', '每天 0:00、12:00'], ['0 */5 * * *', '0 */5 * * *'],
    ['0 8 * * mon', '每周一 8:00'], ['0 8 * * 1-5', '周一至周五 8:00'], ['0 8 * * 0,6', '每周六、日 8:00'], ['0 8 1,15 * *', '每月 1、15 日 8:00'], ['0 8 * 1 *', '0 8 * 1 *'],
  ]) assert.equal(cronText(expr), text);
});
