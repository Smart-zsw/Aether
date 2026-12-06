/**
 * Aether 管理页（单页应用）。页面外壳由 Surge 脚本输出，本文件挂载应用，绘制侧边栏与顶栏，并按 hash 路由切换页面。
 */
import './styles.css';
import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { MODE, logout } from './lib/api.js';
import { useResource, useTick } from './lib/hooks.js';
import { ago } from './lib/format.js';
import { SURGE_LOGO } from './components/logos.js';
import { useRoute, href } from './lib/router.js';
import { THEMES, applyTheme, getTheme, setTheme } from './lib/theme.js';
import { onPageHead, pageHead } from './lib/page.js';
import { setupFlagFont } from './lib/flags.js';
import { GitHubMark, Icon } from './components/icons.jsx';
import { HOMEPAGE } from '../version.js';
import { Button } from './components/ui.jsx';
import { Toasts } from './components/overlay.jsx';
import { CommandPalette } from './components/CommandPalette.jsx';
import { ActivityDrawer } from './components/Activity.jsx';
import { Overview } from './pages/Overview.jsx';
import { Subscriptions } from './pages/Subscriptions.jsx';
import { SubscriptionDetail } from './pages/SubscriptionDetail.jsx';
import { Processing } from './pages/Processing.jsx';
import { Clients } from './pages/Clients.jsx';
import { Publish } from './pages/Publish.jsx';
import { Settings } from './pages/Settings.jsx';

applyTheme(getTheme());
setupFlagFont();

const NAV = [
  ['', '总览', 'overview'],
  ['subscriptions', '机场订阅', 'subs'],
  ['processing', '节点处理', 'process'],
  ['clients', '客户端订阅', 'clients'],
  ['publish', '发布', 'publish'],
  ['settings', '设置', 'settings'],
];
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** 侧边栏角标：有待处理事项时显示红色或橙色计数，否则显示中性的数量。 */
function badgesFrom(ov) {
  const out = {};
  if (!ov) return out;
  const subAlerts = ov.alerts.filter(a => a.to.startsWith('/subscriptions'));
  out.subscriptions = subAlerts.length
    ? { count: subAlerts.length, level: subAlerts.some(a => a.level === 'bad') ? 'bad' : 'warn', label: subAlerts.length + ' 项需要处理' }
    : ov.subs.length ? { count: ov.subs.length, level: 'plain', label: ov.subs.length + ' 个订阅' } : null;
  if (ov.rules) out.processing = { count: ov.rules, level: 'plain', label: ov.rules + ' 条规则' };
  if (ov.publish.state === 'failing') out.publish = { count: ov.publish.reasons.length || 1, level: 'bad', label: '未通过校验' };
  return out;
}

/** 侧边栏底部的 Surge 状态：版本、运行状态、最近一次写入与发布。 */
function SurgeStatus({ ov }) {
  useTick(30000);
  const surge = ov && ov.surge;
  const pub = ov && ov.publish;
  const bad = !!(ov && (ov.pipeline.error || (pub && pub.state === 'failing')));
  return (
    <div class={'status-card' + (bad ? ' warn' : '')}>
      <div class="status-top">
        <img class="status-logo" src={SURGE_LOGO} alt="" />
        <div class="status-id">
          <div class="status-name">Surge{surge && surge.system === 'macOS' ? ' Mac' : ''}</div>
          <div class="status-ver" title={surge && surge.build ? '构建 ' + surge.build : undefined}>{surge && surge.version ? '版本 ' + surge.version : '—'}</div>
        </div>
        <span class="live" title={bad ? '需要处理' : 'Aether 正在 Surge 中运行'}><span class="live-dot" />{bad ? '需处理' : '运行中'}</span>
      </div>
      <div class="status-lines">
        <div><span>写入节点</span><b>{ov ? ov.pipeline.written + ' 个' : '—'}</b></div>
        <div><span>最近同步</span><b>{ov && ov.pipeline.syncedAt ? ago(ov.pipeline.syncedAt) : '—'}</b></div>
        <div><span>最近发布</span><b>{pub && pub.at ? ago(pub.at) : '—'}</b></div>
      </div>
      <div class="status-foot">
        <span>{MODE === 'public' ? '公网入口' : '本机入口'}</span>
        {MODE === 'public' && <Button variant="ghost" size="sm" icon="logout" onClick={logout}>退出登录</Button>}
      </div>
    </div>
  );
}

function Sidebar({ section, badges, open, ov, onNavigate, onSearch }) {
  const icon = document.querySelector('link[rel="icon"]');
  const version = (document.querySelector('meta[name="aether-version"]') || {}).content;
  return (
    <nav class={'sidebar' + (open ? ' open' : '')} aria-label="主导航">
      <div class="brand">
        {icon && <img src={icon.getAttribute('href')} alt="" />}
        <div class="brand-text">
          <div class="brand-name">Aether{version && <span class="brand-ver">v{version}</span>}</div>
          <div class="brand-sub">Surge 订阅管理</div>
        </div>
      </div>
      <button type="button" class="side-search" onClick={onSearch}>
        <Icon name="search" /><span>搜索</span><kbd>{IS_MAC ? '⌘' : 'Ctrl'} K</kbd>
      </button>
      <div class="nav">
        {NAV.map(([id, label, ic]) => {
          const b = badges[id];
          return (
            <a key={id} class={'nav-item' + (section === id ? ' active' : '')} href={href(id)} aria-current={section === id ? 'page' : undefined} onClick={onNavigate}>
              <Icon name={ic} />{label}
              {b ? <span class={'nav-badge ' + b.level} aria-label={b.label}>{b.count}</span> : null}
            </a>
          );
        })}
      </div>
      <SurgeStatus ov={ov} />
    </nav>
  );
}

/** 外观：点击依次切换跟随系统、浅色、深色，图标表示当前模式（只保存在当前浏览器）。 */
function ThemeButton() {
  const [t, setT] = useState(getTheme);
  const i = THEMES.findIndex(x => x[0] === t);
  const next = THEMES[(i + 1) % THEMES.length];
  return (
    <Button variant="ghost" iconOnly icon={t === 'dark' ? 'moon' : t === 'light' ? 'sun' : 'auto'} title={'外观：' + THEMES[i][1] + '（点击切换为' + next[1] + '）'}
      onClick={() => { setTheme(next[0]); setT(next[0]); }} />
  );
}

function Topbar({ fallbackTitle, onMenu, onActivity }) {
  const [h, setH] = useState(pageHead);
  useEffect(() => onPageHead(setH), []);
  return (
    <header class="topbar">
      <Button class="only-narrow" variant="ghost" iconOnly icon="menu" title="打开导航" onClick={onMenu} />
      <div class="topbar-head">
        {h.back && <a class="btn btn-ghost btn-icon" href={h.back.href} title={'返回' + h.back.label} aria-label={'返回' + h.back.label}><Icon name="chevronLeft" /></a>}
        <div class="topbar-titles">
          <h1 class="topbar-title">{h.title || fallbackTitle}</h1>
          {h.sub && <p class="topbar-sub">{h.sub}</p>}
        </div>
      </div>
      {h.actions && <div class="topbar-actions">{h.actions}</div>}
      <div class="topbar-tools">
        <Button variant="ghost" iconOnly icon="activity" title="活动记录" onClick={onActivity} />
        <ThemeButton />
        <a class="btn btn-ghost btn-icon" href={HOMEPAGE} target="_blank" rel="noopener noreferrer" title="GitHub 仓库" aria-label="GitHub 仓库"><GitHubMark /></a>
      </div>
    </header>
  );
}

function Page({ route }) {
  const [a, b] = route;
  if (!a) return <Overview />;
  if (a === 'subscriptions') return b ? <SubscriptionDetail id={b} /> : <Subscriptions />;
  if (a === 'processing') return <Processing scope={b || 'g'} />;
  if (a === 'clients') return <Clients />;
  if (a === 'publish') return <Publish />;
  if (a === 'settings') return <Settings />;
  return <div class="empty"><p class="empty-title">页面不存在</p><a href={href()}>返回总览</a></div>;
}

function App() {
  const route = useRoute();
  const ov = useResource('overview');
  const [menu, setMenu] = useState(false);
  const [palette, setPalette] = useState(false);
  const [activity, setActivity] = useState(false);
  const section = route[0] || '';
  const title = (NAV.find(n => n[0] === section) || NAV[0])[1];
  useEffect(() => { document.title = title + ' · Aether'; setMenu(false); }, [route.join('/')]);
  useEffect(() => {
    const onKey = e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(p => !p); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div class="app">
      {menu && <div class="scrim" onClick={() => setMenu(false)} />}
      <Sidebar section={section} badges={badgesFrom(ov.data)} open={menu} ov={ov.data} onNavigate={() => setMenu(false)} onSearch={() => { setMenu(false); setPalette(true); }} />
      <div class="main-col">
        <Topbar fallbackTitle={title} onMenu={() => setMenu(true)} onActivity={() => setActivity(true)} />
        <main class="main" id="main">
          <div class="page"><Page route={route} /></div>
        </main>
      </div>
      {palette && <CommandPalette overview={ov.data} onClose={() => setPalette(false)} onActivity={() => setActivity(true)} />}
      {activity && <ActivityDrawer onClose={() => setActivity(false)} />}
      <Toasts />
    </div>
  );
}

render(<App />, document.getElementById('app'));
