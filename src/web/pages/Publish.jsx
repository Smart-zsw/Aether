import { useState } from 'preact/hooks';
import { act } from '../lib/api.js';
import { useResource } from '../lib/hooks.js';
import { ago, dateTime } from '../lib/format.js';
import { Button, Kpi, Loading, Notice, PageHead, Row, Section } from '../components/ui.jsx';
import { confirmDialog } from '../components/overlay.jsx';

const STATE = { ok: ['ok', '已发布'], failing: ['bad', '未通过校验'], busy: ['warn', '正在生成'], none: ['bad', '尚未发布'] };
const WHY = { 'profile-reloaded': '配置重载', 'engine-started': 'Surge 启动', cron: '每日定时', manual: '手动', manually: '手动', 'first-request': '首次请求' };
const TARGET = { Surge: 'Surge', Clash: 'Clash', V2Ray: '通用订阅' };
const TABS = [['nodes', '未导出的节点'], ['groups', '策略组调整'], ['rules', '未导出的规则'], ['approx', '近似转换'], ['other', '其他']];

function Report({ rep }) {
  const tabs = TABS.filter(([k]) => rep[k] && rep[k].length);
  const [tab, setTab] = useState(tabs.length ? tabs[0][0] : null);
  const [target, setTarget] = useState('');
  if (!tabs.length && !(rep.warn && rep.warn.length) && !(rep.rulesets && rep.rulesets.length)) return <p class="muted">所有内容都已按原样导出到各客户端。</p>;
  const list = tab ? rep[tab] || [] : [];
  const targets = Array.from(new Set(list.map(x => x.target).filter(Boolean)));
  const shown = list.filter(x => !target || x.target === target);
  const omitted = (rep.rulesets || []).reduce((a, x) => a + (Number((/(\d+)/.exec(x.reason) || [])[1]) || 0), 0);
  return (
    <div class="stack">
      {tabs.length > 0 && (
        <div class="panel">
          <div class="tabs" role="tablist">
            {tabs.map(([k, t]) => <button key={k} type="button" role="tab" class="tab" aria-selected={tab === k ? 'true' : 'false'} onClick={() => { setTab(k); setTarget(''); }}>{t}<span class="count">{rep[k].length}</span></button>)}
            {targets.length > 0 && (
              <select class="select" aria-label="按客户端筛选" style={{ width: 'auto', marginLeft: 'auto', minHeight: '28px', padding: '2px 8px' }} value={target} onChange={e => setTarget(e.currentTarget.value)}>
                <option value="">全部客户端</option>
                {targets.map(t => <option key={t} value={t}>{TARGET[t] || t}</option>)}
              </select>
            )}
          </div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th>项目</th><th>客户端</th><th>说明</th></tr></thead>
              <tbody>
                {shown.slice(0, 300).map((x, i) => (
                  <tr key={i}><td class="mono">{x.name || x.item || x.rule || x.source || ''}</td><td class="nowrap">{TARGET[x.target] || x.target || '—'}</td><td class="muted">{x.reason || x.detail || ''}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          {shown.length > 300 && <p class="muted small" style={{ padding: '0 14px 12px' }}>其余 {shown.length - 300} 项未显示</p>}
        </div>
      )}
      {omitted > 0 && <p class="muted small">另有 {rep.rulesets.length} 个规则集中的 {omitted} 条 Surge 专用条目（如 USER-AGENT、PROCESS-NAME）在 Clash 配置中省略，其中的域名与 IP 规则不受影响。</p>}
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
        const [kind, text] = STATE[d.state];
        const c = d.counts;
        return (
          <>
            {d.state === 'failing' && (
              <Notice kind="bad">
                <b>最新更改未通过校验，客户端仍在使用 {dateTime(d.at)} 的版本。</b>
                <ul class="reasons">{d.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
                {d.pendingAt ? <div style={{ marginTop: '10px' }}><Button variant="danger" solid onClick={async () => {
                  if (await confirmDialog({ title: '强制发布？', text: '跳过校验，直接发布 ' + dateTime(d.pendingAt) + ' 生成的版本。请先确认上面列出的问题不影响使用。', confirm: '强制发布', danger: true })) act('force');
                }}>强制发布</Button></div> : null}
              </Notice>
            )}
            <div class="kpis">
              <Kpi label="当前版本" value={text} icon="publish" kind={kind} note={d.forced ? '强制发布' : d.at ? dateTime(d.at) : '—'} noteKind={d.forced ? 'warn' : ''} />
              <Kpi label="发布时间" value={d.at ? ago(d.at) : '—'} icon="clock" note={d.lastRunAt ? '最近检查：' + (WHY[d.why] || d.why) + '，' + ago(d.lastRunAt) : '尚未检查'} />
              <Kpi label="Surge 配置" value={c ? c.nodes : '—'} unit="个节点" icon="nodes" note={c ? '策略组 ' + c.groups + '，规则 ' + c.rules : ''} />
              <Kpi label="Clash 最低内核" value={d.minCore || '—'} icon="server" note="mihomo" />
            </div>
            {c && (
              <Section title="各客户端内容">
                <div class="panel table-wrap">
                  <table class="table">
                    <thead><tr><th>客户端</th><th class="num">节点</th><th class="num">策略组</th><th class="num">规则</th><th class="num hide-narrow">内嵌规则集</th></tr></thead>
                    <tbody>
                      <tr><td>Surge</td><td class="num">{c.nodes}</td><td class="num">{c.groups}</td><td class="num">{c.rules}</td><td class="num hide-narrow">—</td></tr>
                      <tr><td>Clash</td><td class="num">{c.mNodes}</td><td class="num">{c.mGroups}</td><td class="num">{c.mRules}</td><td class="num hide-narrow">{c.providers}</td></tr>
                      <tr><td>通用订阅</td><td class="num">{c.vNodes || 0}</td><td class="num">—</td><td class="num">—</td><td class="num hide-narrow">—</td></tr>
                    </tbody>
                  </table>
                </div>
              </Section>
            )}
            {d.hints.length > 0 && <Section title="注意事项"><Notice kind="warn"><ul class="reasons">{d.hints.map((h, i) => <li key={i}>{h}</li>)}</ul></Notice></Section>}
            <Section title="导出报告" note="未能原样转换的内容">{d.report ? <Report rep={d.report} /> : <p class="muted">尚未生成。</p>}</Section>
            <Section title="版本操作">
              <div class="panel">
                {d.externalCount > 0 && <Row title="更新外部策略组" desc={'重新下载 ' + d.externalCount + ' 个外部策略组的节点列表并重新生成'} end={<Button onClick={() => act('refresh')}>更新</Button>} />}
                <Row title="回滚" desc={d.prevAt ? '恢复到 ' + dateTime(d.prevAt) + ' 发布的版本' : '没有可回滚的版本'}
                  end={<Button disabled={!d.prevAt} onClick={async () => {
                    if (await confirmDialog({ title: '回滚到上一版本？', text: '客户端下次更新时会拿到 ' + dateTime(d.prevAt) + ' 的版本。', confirm: '回滚' })) act('rollback');
                  }}>回滚</Button>} />
              </div>
            </Section>
          </>
        );
      }}</Loading>
    </>
  );
}
