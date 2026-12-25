import { useMemo, useState } from 'preact/hooks';
import { act } from '../lib/api.js';
import { useResource, useRows } from '../lib/hooks.js';
import { ago, dateTime } from '../lib/format.js';
import { PUBLISH_STATE } from '../lib/status.js';
import { Button, Empty, Kpi, Loading, Notice, PageHead, Row, Section, ShowMore } from '../components/ui.jsx';
import { confirmDialog } from '../components/overlay.jsx';

const WHY = { 'profile-reloaded': '配置重载', 'engine-started': 'Surge 启动', cron: '每日定时', 'sub-update': '订阅定时更新', manual: '管理页手动', manually: '脚本手动运行', 'first-request': '首次请求', 'version-changed': '脚本更新' };
const TABS = [['nodes', '未导出的节点'], ['groups', '策略组调整'], ['rules', '未导出的规则'], ['rulesets', '规则集调整'], ['approx', '近似转换'], ['other', '其他']];
const REPORT_LIMIT = 50;
const NONE = [];
const num = v => v == null ? '—' : v;

/** 导出报告。条目为 {item, target, reason}，target 为客户端 id，titles 给出其显示名称。 */
function Report({ rep, titles }) {
  const tabs = TABS.filter(([k]) => rep[k] && rep[k].length);
  // target 为筛选的客户端，只对当前标签有效
  const [view, setView] = useState({ tab: '', target: '' });
  // 重新生成后，原来选的标签或客户端可能已没有内容，这时回到第一个标签、全部客户端
  const tab = tabs.some(([k]) => k === view.tab) ? view.tab : tabs.length ? tabs[0][0] : '';
  const list = rep[tab] || NONE;
  const targets = Array.from(new Set(list.map(x => x.target).filter(Boolean)));
  const target = targets.includes(view.target) ? view.target : '';
  const shown = useMemo(() => (target ? list.filter(x => x.target === target) : list), [list, target]);
  const { rows, ...more } = useRows(shown, REPORT_LIMIT, tab + ' ' + target, (x, i) => (
    <tr key={i}><td class="mono">{x.item}</td><td class="nowrap">{titles[x.target]}</td><td class="muted">{x.reason}</td></tr>
  ));
  if (!tabs.length && !(rep.warn && rep.warn.length)) return <div class="panel"><Empty title="没有需要留意的内容">所有内容都已按原样导出到各客户端。</Empty></div>;
  return (
    <div class="stack">
      {tabs.length > 0 && (
        <div class="panel">
          <div class="tabs" role="tablist">
            {tabs.map(([k, t]) => <button key={k} type="button" role="tab" class="tab" aria-selected={tab === k ? 'true' : 'false'} onClick={() => setView({ tab: k, target: '' })}>{t}<span class="count">{rep[k].length}</span></button>)}
            {targets.length > 0 && (
              <select class="select compact" aria-label="按客户端筛选" value={target} onChange={e => setView({ tab, target: e.currentTarget.value })}>
                <option value="">全部客户端</option>
                {targets.map(t => <option key={t} value={t}>{titles[t]}</option>)}
              </select>
            )}
          </div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>项目</th><th>客户端</th><th>说明</th></tr></thead>
              <tbody>
                {rows}
              </tbody>
            </table>
          </div>
          <ShowMore {...more} />
        </div>
      )}
      {rep.warn && rep.warn.length > 0 && <Notice kind="warn"><b>解析警告</b><ul class="reasons">{rep.warn.map((w, i) => <li key={i}>{w}</li>)}</ul></Notice>}
    </div>
  );
}

export function Publish() {
  const res = useResource('publish');
  return (
    <>
      <PageHead title="发布" sub="Surge 配置变化后，Aether 转换出各客户端的配置并校验；通过后才替换正在提供的版本，未通过时保留上一版本。"
        actions={<Button variant="primary" icon="refresh" onClick={() => act('regen')}>立即生成</Button>} />
      <Loading res={res}>{d => {
        const [kind, text] = PUBLISH_STATE[d.state];
        const c = d.counts && d.counts.byTarget;
        const titles = d.titles;
        return (
          <>
            {d.state === 'failing' && (
              <Notice kind="bad">
                <b>{d.stale ? 'Aether 已更新到 ' + d.stale + '，但新版本未通过校验，订阅暂时不可用（客户端收到 503，稍后重试）。' : '最新更改未通过校验，客户端仍在使用 ' + dateTime(d.at) + ' 的版本。'}</b>
                <ul class="reasons">{d.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                {d.pendingAt ? <div style={{ marginTop: '10px' }}><Button variant="danger" solid onClick={async () => {
                  if (await confirmDialog({ title: '强制发布？', text: '跳过校验，直接发布 ' + dateTime(d.pendingAt) + ' 生成的版本。请先确认上面列出的问题不影响使用。', confirm: '强制发布', danger: true })) act('force');
                }}>强制发布</Button></div> : null}
              </Notice>
            )}
            <div class="kpis">
              <Kpi label="当前版本" value={text} icon="publish" kind={kind} note={d.forced ? '强制发布' : d.at ? dateTime(d.at) : '—'} noteKind={d.forced ? 'warn' : ''} />
              <Kpi label="发布时间" value={d.at ? ago(d.at) : '—'} icon="clock" note={d.lastRunAt ? '最近检查：' + (WHY[d.why] || d.why) + '，' + ago(d.lastRunAt) : '尚未检查'} />
              <Kpi label={titles.surge + ' 配置'} value={c ? c.surge.nodes : '—'} unit="个节点" icon="nodes" note={c ? '策略组 ' + c.surge.groups + '，规则 ' + c.surge.rules : ''} />
              <Kpi label={titles.clash + ' 最低内核'} value={(c && c.clash.minCore) || '—'} icon="server" note={d.features.clash ? 'mihomo；部分节点需要更高版本' : 'mihomo'} />
            </div>
            {c && (
              <Section title="各客户端内容" note="节点数按最新版本计；「按版本启用」的特性只提供给达到该版本的客户端，更早的版本自动忽略">
                <div class="panel table-wrap">
                  <table class="table">
                    <thead><tr><th>客户端</th><th class="num">节点</th><th class="num">策略组</th><th class="num">规则</th><th class="num hide-narrow">规则集</th><th>按版本启用</th></tr></thead>
                    <tbody>
                      {Object.keys(titles).filter(id => c[id]).map(id => (
                        <tr key={id}><td>{titles[id]}</td><td class="num">{num(c[id].nodes)}</td><td class="num">{num(c[id].groups)}</td><td class="num">{num(c[id].rules)}</td><td class="num hide-narrow">{num(c[id].rulesets)}</td>
                          <td class="muted small">{(d.features[id] || []).map(f => f.title + (f.since ? '（' + f.since + ' 起）' : '')).join('、') || '—'}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Section>
            )}
            {d.hints.length > 0 && <Section title="注意事项"><Notice kind="warn"><ul class="reasons">{d.hints.map((h, i) => <li key={i}>{h}</li>)}</ul></Notice></Section>}
            <Section title="版本操作">
              <div class="panel">
                {d.externalCount > 0 && <Row title="更新外部策略组" desc={'重新下载 ' + d.externalCount + ' 个外部策略组的节点列表并重新生成'} end={<Button onClick={() => act('refresh')}>更新</Button>} />}
                <Row title="回滚" desc={!d.prevAt ? '没有可回滚的版本' : d.prevOther ? '上一版本由' + (d.prevVersion ? ' Aether ' + d.prevVersion + ' ' : '其他版本的 Aether ') + '生成，无法回滚到其他版本生成的内容' : '恢复到 ' + dateTime(d.prevAt) + ' 发布的版本'}
                  end={<Button disabled={!d.prevAt || d.prevOther} onClick={async () => {
                    if (await confirmDialog({ title: '回滚到上一版本？', text: '客户端下次更新时会拿到 ' + dateTime(d.prevAt) + ' 的版本。', confirm: '回滚' })) act('rollback');
                  }}>回滚</Button>} />
              </div>
            </Section>
            <Section title="导出报告" note="未能原样转换的内容">{d.report ? <Report rep={d.report} titles={titles} /> : <div class="panel"><Empty title="尚未生成">生成一次后，未能原样转换的内容会列在这里。</Empty></div>}</Section>
          </>
        );
      }}</Loading>
    </>
  );
}
