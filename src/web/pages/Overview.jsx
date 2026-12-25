import { MODE, act } from '../lib/api.js';
import { useResource } from '../lib/hooks.js';
import { ago, runAt, until } from '../lib/format.js';
import { PUBLISH_STATE, subState, writeText } from '../lib/status.js';
import { Usage } from '../components/Usage.jsx';
import { href } from '../lib/router.js';
import { Button, Empty, Kpi, LinkButton, Loading, Notice, PageHead, Row, Section } from '../components/ui.jsx';
import { FlowDiagram } from '../components/FlowDiagram.jsx';
import { CopyButton } from '../components/CopyButton.jsx';
import { QrButton } from '../components/QrModal.jsx';
import { Icon } from '../components/icons.jsx';
import { CLIENT_LOGO } from '../components/logos.js';

/** 最近的一次自动更新；next 为接口中的 nextUpdate，没有自动更新的订阅时为 null。 */
function NextUpdate({ next, offset }) {
  if (!next) return <Kpi label="下次自动更新" value="未开启" icon="calendar" note="没有开启自动更新的订阅" />;
  const [day, time] = runAt(next.at, offset);
  return <Kpi label="下次自动更新" value={time} unit={day} icon="calendar" note={next.count + ' 个订阅，' + until(next.at)} />;
}

function SubHealth({ s }) {
  const [level, text] = subState(s);
  return (
    <a class={'list-row stacked' + (s.enabled ? '' : ' off')} href={href('subscriptions', s.id)}>
      <div class="list-line">
        <b>{s.name}</b><span class="muted small">{s.nodes} 个节点</span>
        <span class={'list-end small ' + (level === 'ok' || level === 'off' ? 'muted' : 'tone-' + level)}>{level === 'ok' ? ago(s.at) + '更新' : text}</span>
      </div>
      <Usage t={s.traffic} />
    </a>
  );
}

function ClientQuick({ t }) {
  return (
    <div class="list-row">
      <img class="app-logo sm" src={CLIENT_LOGO[t.id]} alt="" />
      <b>{t.title}</b>
      <span class="list-end">
        <CopyButton size="sm" variant="ghost" iconOnly text={t.url} label={'复制 ' + t.title + ' 订阅地址'} />
        <QrButton size="sm" variant="ghost" iconOnly title={t.title} text={t.importLink || t.url} />
      </span>
    </div>
  );
}

/** 配套的规则库 surge-rules：由 Surge 从网址安装并自动更新，Aether 不自带规则。 */
const RULES_HOME = 'https://github.com/Smart-zsw/surge-rules';
const RULES_INSTALL = 'surge:///install-config?url=' + encodeURIComponent('https://raw.githubusercontent.com/Smart-zsw/surge-rules/release/Surge.conf');

/** 开始使用：还没有订阅，或还没有客户端拉取过时显示。节点写入当前使用的配置，所以先安装规则再添加订阅。 */
function Guide({ d }) {
  const added = d.subs.length > 0, pulled = d.targets.some(t => t.pull);
  if (added && pulled) return null;
  const step = (n, title, desc, done, action) => (
    <Row lead={<span class={'step-mark' + (done ? ' done' : '')}>{done ? <Icon name="check" size={14} /> : n}</span>} title={title} desc={desc} end={!done && action} />
  );
  const link = (to, text) => <LinkButton size="sm" variant="soft" href={to}>{text}</LinkButton>;
  return (
    <Section title="开始使用">
      <div class="panel">
        {step(1, '安装分流规则', <>配套的 <a href={RULES_HOME} target="_blank" rel="noopener noreferrer">surge-rules</a> 包含策略组与规则，由 Surge 自动更新。安装时只勾选 [Proxy Group] 与 [Rule]，完成后切换到新配置。已有自己的规则可以跳过。</>, false,
          MODE === 'public' ? <span class="muted small">请在 Mac 上操作</span> : link(RULES_INSTALL, '在 Surge 中安装'))}
        {step(2, '添加机场订阅', '节点写入 Surge 当前使用的配置，按地区自动归入各策略组', added, link(href('subscriptions', { add: '' }), '添加订阅'))}
        {step(3, '导入其他设备', '手机、电脑上的客户端使用同一套节点与规则', pulled, link(href('clients'), '查看地址'))}
      </div>
    </Section>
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
              <div class="panel" role="group" aria-label="需要处理">
                {d.alerts.map((a, i) => (
                  <a key={i} class={'list-row alert ' + a.level} href={'#' + a.to}>
                    <Icon name="warn" size={15} /><span>{a.text}</span><Icon name="chevronRight" size={14} />
                  </a>
                ))}
              </div>
            )}
            {!d.host && <Notice kind="warn">尚未在模块参数中填写 host，客户端订阅地址暂时无法生成。在 Surge 的模块设置里填写后即可使用。</Notice>}
            <Guide d={d} />
            <div class="kpis">
              <Kpi label="机场订阅" value={d.subs.length} unit="个" icon="subs" href={href('subscriptions')}
                note={d.subs.length ? ok + ' 个正常' + (broken ? '，' + broken + ' 个下载失败' : '') : '尚未添加'} noteKind={broken ? 'bad' : d.subs.length ? 'ok' : ''} kind={broken ? 'bad' : ''} />
              <Kpi label="写入 Surge 的节点" value={d.pipeline.written} unit="个" icon="process" href={href('processing')}
                note={writeText(d.pipeline)} noteKind={d.pipeline.error ? 'bad' : ''} />
              <Kpi label="客户端配置" value={pubText} icon="publish" kind={pubKind === 'ok' ? 'ok' : pubKind} href={href('publish')}
                note={d.publish.at ? ago(d.publish.at) + '发布' : '尚未发布'} noteKind={pubKind === 'ok' ? '' : pubKind} />
              <NextUpdate next={d.nextUpdate} offset={d.autoDefault.offset} />
            </div>
            <section class="panel">
              <FlowDiagram data={d} />
            </section>
            <div class="two-col">
              <Section title="机场订阅" note="流量用量与到期时间" actions={<a class="small" href={href('subscriptions')}>管理订阅</a>}>
                {d.subs.length ? <div class="panel">{d.subs.map(s => <SubHealth key={s.id} s={s} />)}</div>
                  : <div class="panel"><Empty title="还没有机场订阅" action={<LinkButton variant="primary" icon="plus" href={href('subscriptions', { add: '' })}>添加订阅</LinkButton>}>{'添加后，节点会加上前缀写入 Surge' + (d.autoDefault.on ? '，并定时自动更新。' : '。')}</Empty></div>}
              </Section>
              <Section title="客户端订阅" note="复制链接或扫码导入" actions={<a class="small" href={href('clients')}>全部地址</a>}>
                {d.targets.some(t => t.url) ? <div class="panel">{d.targets.filter(t => t.url).map(t => <ClientQuick key={t.id} t={t} />)}</div>
                  : <div class="panel panel-pad muted">填写模块参数 host 后生成订阅地址。</div>}
              </Section>
            </div>
          </>
        );
      }}</Loading>
    </>
  );
}
