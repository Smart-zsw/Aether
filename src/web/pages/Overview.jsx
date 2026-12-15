import { act } from '../lib/api.js';
import { useResource } from '../lib/hooks.js';
import { ago } from '../lib/format.js';
import { PUBLISH_STATE, pullText } from '../lib/status.js';
import { Usage } from '../components/Usage.jsx';
import { href } from '../lib/router.js';
import { Button, Empty, Kpi, Loading, Notice, PageHead, Section } from '../components/ui.jsx';
import { FlowDiagram } from '../components/FlowDiagram.jsx';
import { CopyButton } from '../components/CopyButton.jsx';
import { QrButton } from '../components/QrModal.jsx';
import { Icon } from '../components/icons.jsx';
import { CLIENT_LOGO } from '../components/logos.js';

/** 下一次每日更新距现在的描述。时间点由服务端按 Surge 所在设备的时区算好（at 为 Unix 秒）。 */
function nextDaily(at) {
  const h = Math.round((at * 1000 - Date.now()) / 3600000);
  return h < 1 ? '1 小时内' : h + ' 小时后';
}

function SubHealth({ s }) {
  const bad = s.enabled && s.error;
  return (
    <a class="health" href={href('subscriptions', s.id)}>
      <div class="health-head">
        <span class={'health-icon ' + (!s.enabled ? 'off' : bad ? 'bad' : 'ok')}><Icon name={bad ? 'warn' : 'check'} size={14} /></span>
        <b>{s.name}</b>
        <span class="count-tag">{s.nodes} 节点</span>
        <span class="health-meta">{!s.enabled ? '已停用' : bad ? '下载失败' : ago(s.at) + '更新'}</span>
      </div>
      <Usage t={s.traffic} />
    </a>
  );
}

function ClientMini({ t }) {
  return (
    <div class="mini">
      <div class="mini-head">
        <b class="mini-title"><img class="app-logo sm" src={CLIENT_LOGO[t.id]} alt="" />{t.title}</b>
        <span class="tag-type">{t.file}</span>
      </div>
      <div class="url-box" title={t.url}>{t.url}</div>
      <div class="mini-foot">
        <span class="faint small">{pullText(t)}</span>
        <div class="card-actions">
          <QrButton size="sm" title={t.title} text={t.importLink || t.url} />
          <CopyButton size="sm" variant="primary" text={t.url} label="复制链接" ariaLabel={'复制 ' + t.title + ' 订阅地址'} />
        </div>
      </div>
    </div>
  );
}

export function Overview() {
  const res = useResource('overview');
  return (
    <>
      <PageHead title="总览" sub="机场节点经过处理写入 Surge，再以 Surge 配置为准分发给各个客户端"
        actions={<>
          <Button icon="refresh" onClick={() => act('sub-update-all')}>更新全部订阅</Button>
          <Button variant="primary" icon="publish" onClick={() => act('regen')}>立即生成</Button>
        </>} />
      <Loading res={res}>{d => {
        const ok = d.subs.filter(s => s.enabled && !s.error && s.downloaded).length;
        const broken = d.subs.filter(s => s.enabled && s.error).length;
        const [pubKind, pubText] = PUBLISH_STATE[d.publish.state];
        return (
          <>
            {d.moduleOutdated && <Notice kind="warn"><b>Aether 模块需要更新</b>：在 Surge 的「模块」中更新 Aether，之后脚本会继续自动更新。</Notice>}
            {d.alerts.length > 0 && (
              <div class="panel alert-list" role="list" aria-label="需要处理">
                {d.alerts.map((a, i) => (
                  <a key={i} role="listitem" class={'alert-row ' + a.level} href={'#' + a.to}>
                    <Icon name="warn" size={15} /><span>{a.text}</span><Icon name="chevronRight" size={14} />
                  </a>
                ))}
              </div>
            )}
            {!d.host && <Notice kind="warn">尚未在模块参数中填写 host，客户端订阅地址暂时无法生成。在 Surge 的模块设置里填写后即可使用。</Notice>}
            <div class="kpis">
              <Kpi label="机场订阅" value={d.subs.length} unit="个" icon="subs" href={href('subscriptions')}
                note={d.subs.length ? ok + ' 个正常' + (broken ? '，' + broken + ' 个下载失败' : '') : '尚未添加'} noteKind={broken ? 'bad' : d.subs.length ? 'ok' : ''} kind={broken ? 'bad' : ''} />
              <Kpi label="写入 Surge 的节点" value={d.pipeline.written} unit="个" icon="process" href={href('processing')}
                note={d.pipeline.error ? '写入失败' : d.pipeline.skipped ? d.pipeline.skipped + ' 个 Surge 不支持' : '已写入当前配置的 [Proxy]'} noteKind={d.pipeline.error ? 'bad' : ''} />
              <Kpi label="客户端配置" value={pubText} icon="publish" kind={pubKind === 'ok' ? 'ok' : pubKind} href={href('publish')}
                note={d.publish.at ? ago(d.publish.at) + '发布' : '尚未发布'} noteKind={pubKind === 'ok' ? '' : pubKind} />
              {d.autoUpdating ? <Kpi label="下次自动更新" value="1:00" unit="每天" icon="calendar" note={nextDaily(d.nextDailyAt)} />
                : <Kpi label="下次自动更新" value="未开启" icon="calendar" note="没有开启自动更新的订阅" />}
            </div>
            <section class="panel flow-card">
              <FlowDiagram data={d} />
            </section>
            <div class="two-col">
              <Section title="机场订阅" note="流量用量与到期时间" actions={<a class="small" href={href('subscriptions')}>管理全部</a>}>
                {d.subs.length ? <div class="health-list">{d.subs.map(s => <SubHealth key={s.id} s={s} />)}</div>
                  : <div class="panel"><Empty title="还没有机场订阅" action={<a class="btn btn-primary" href={href('subscriptions', { add: '' })}><Icon name="plus" />添加订阅</a>}>{'添加后，节点会加上前缀写入 Surge' + (d.autoUpdateDefault ? '，并每天自动更新。' : '。')}</Empty></div>}
              </Section>
              <Section title="客户端订阅" note="复制链接或扫码导入" actions={<a class="small" href={href('clients')}>全部</a>}>
                {d.targets.some(t => t.url) ? <div class="mini-list">{d.targets.filter(t => t.url).map(t => <ClientMini key={t.id} t={t} />)}</div>
                  : <div class="panel panel-pad muted">填写模块参数 host 后生成订阅地址。</div>}
              </Section>
            </div>
          </>
        );
      }}</Loading>
    </>
  );
}
