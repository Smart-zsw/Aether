import { act } from '../lib/api.js';
import { useResource } from '../lib/hooks.js';
import { ago } from '../lib/format.js';
import { Button, Loading, Notice, PageHead, Section } from '../components/ui.jsx';
import { CopyButton } from '../components/CopyButton.jsx';
import { QrButton } from '../components/QrModal.jsx';
import { confirmDialog } from '../components/overlay.jsx';
import { CLIENT_LOGO } from '../components/logos.js';

function Client({ t }) {
  return (
    <article class="client-card">
      <div class="client-main">
        <img class="app-logo" src={CLIENT_LOGO[t.id]} alt="" />
        <div class="client-info">
          <div class="client-name">{t.title}<span class="tag-type">{t.file}</span></div>
          <div class="client-desc" title={t.desc}>{t.desc}</div>
          <div class="url-box" title={t.url}>{t.url}</div>
          <div class="client-pull" title={t.pull ? '最近一次被拉取：' + ago(t.pull.at) + '，来自 ' + (t.pull.ua || '未知客户端') : undefined}>
            {t.pull ? <>最近一次被拉取：{ago(t.pull.at)}，来自 <span class="mono">{t.pull.ua || '未知客户端'}</span></> : '还没有客户端拉取过这个地址'}
            {t.nodes != null && <>。当前包含 {t.nodes} 个节点</>}
          </div>
        </div>
      </div>
      <div class="client-actions">
        <CopyButton variant="primary" text={t.url} label="复制链接" ariaLabel={'复制 ' + t.title + ' 订阅地址'} />
        <QrButton title={t.title} text={t.importLink || t.url} hint={t.importLink ? '用手机相机扫描，在 ' + t.title + ' 中打开并导入' : '在客户端中扫描导入'} />
        {t.importLink && <a class="btn" href={t.importLink}>{t.importLabel}</a>}
      </div>
    </article>
  );
}

export function Clients() {
  const res = useResource('clients');
  return (
    <>
      <PageHead title="客户端订阅" sub="其他设备订阅这些地址，即可获得与本机 Surge 一致的节点、策略组和规则，每 24 小时自动更新" />
      <Loading res={res}>{d => (
        <>
          {!d.host ? <Notice kind="warn">尚未在模块参数中填写 host（订阅域名），订阅地址暂时无法生成。</Notice> : (
            <Section title="订阅地址" note="按客户端类型提供，所有设备共用同一个访问令牌"
              actions={<Button size="sm" variant="danger" icon="refresh" title="地址泄露时使用：旧地址立即失效，各客户端需要重新导入" onClick={async () => {
                if (await confirmDialog({ title: '更换订阅地址？', text: '会生成新的访问令牌，当前所有订阅地址立即失效，已导入的客户端需要重新导入新地址。一般只在地址泄露时使用。', confirm: '更换', danger: true })) act('token-rotate');
              }}>更换地址</Button>}>
              <div class="client-list">{d.targets.map(t => <Client key={t.id} t={t} />)}</div>
            </Section>
          )}
        </>
      )}</Loading>
    </>
  );
}
