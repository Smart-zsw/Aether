import { useRef, useState } from 'preact/hooks';
import { MODE, act } from '../lib/api.js';
import { useFocusOnMount, useResource } from '../lib/hooks.js';
import { ago, dateTime, groupSecret } from '../lib/format.js';
import { CronInfo, CronInput, cronProblem } from '../components/CronInput.jsx';
import { Button, Field, Loading, PageHead, Pill, Row, Section, Switch } from '../components/ui.jsx';
import { CopyField, QrCode } from '../components/data.jsx';
import { Dialog, confirmDialog } from '../components/overlay.jsx';

/** 验证码输入框；autofocus 时挂载后获得焦点。 */
function CodeInput({ value, onChange, autofocus }) {
  const ref = useRef(null);
  useFocusOnMount(ref, autofocus);
  return <input ref={ref} class="input mono" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxLength={6} placeholder="6 位验证码" autofocus={autofocus}
    value={value} onInput={e => onChange(e.currentTarget.value.replace(/\D/g, '').slice(0, 6))} aria-label="验证码" />;
}

function TotpSetup({ pending, onClose }) {
  const [setup, setSetup] = useState(pending);
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const begin = async () => { const r = await act('totp-begin', {}, { silent: true, refresh: false }); if (r.ok) setSetup(r.data); else setError(r.message); };
  const confirm = async e => {
    e.preventDefault();
    const r = await act('totp-confirm', { code });
    if (r.ok) onClose(); else setError(r.message);
  };
  return (
    <Dialog wide onClose={onClose}>
      <form onSubmit={confirm}>
        <div class="dialog-body">
          <h2 class="dialog-title">开启两步验证</h2>
          {!setup ? (
            <>
              <p class="dialog-text">开启后，从公网入口登录时除了管理密钥，还要输入验证器应用（如 1Password、Google Authenticator）显示的 6 位验证码。</p>
              {error && <p class="field-error">{error}</p>}
            </>
          ) : (
            <div class="totp">
              <div class="totp-qr"><QrCode text={setup.uri} size={168} /></div>
              <div class="field">
                <p class="dialog-text" style={{ marginBottom: '10px' }}>用验证器应用扫描二维码；无法扫描时手动输入密钥：</p>
                <div class="secret">{groupSecret(setup.secret)}</div>
                <Field label="输入应用显示的验证码以确认" error={error}><CodeInput value={code} onChange={setCode} autofocus /></Field>
              </div>
            </div>
          )}
        </div>
        <div class="dialog-foot">
          <Button onClick={onClose}>取消</Button>
          {!setup ? <Button variant="primary" onClick={begin}>继续</Button> : <Button variant="primary" type="submit" disabled={code.length !== 6} onClick={confirm}>开启</Button>}
        </div>
      </form>
    </Dialog>
  );
}

function TotpDisable({ onClose }) {
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const submit = async e => { e.preventDefault(); const r = await act('totp-disable', { code }); if (r.ok) onClose(); else setError(r.message); };
  return (
    <Dialog onClose={onClose}>
      <form onSubmit={submit}>
        <div class="dialog-body">
          <h2 class="dialog-title">关闭两步验证</h2>
          <p class="dialog-text" style={{ marginBottom: '12px' }}>关闭后，公网登录只需要管理密钥。请输入验证器应用当前显示的验证码确认。</p>
          <Field error={error}><CodeInput value={code} onChange={setCode} autofocus /></Field>
        </div>
        <div class="dialog-foot">
          <Button onClick={onClose}>取消</Button>
          <Button variant="danger" solid type="submit" disabled={code.length !== 6} onClick={submit}>关闭两步验证</Button>
        </div>
      </form>
    </Dialog>
  );
}

/** 公网入口地址：复制、自定义路径或随机生成。 */
function PublicEntry({ d }) {
  const current = new URL(d.publicUrl).pathname.replace(/^\/aether\/|\/$/g, '');
  const [path, setPath] = useState(current);
  const [error, setError] = useState('');
  const apply = async (name, params, text) => {
    if (!(await confirmDialog({ title: '更换公网入口地址？', text: text + '旧地址会立即失效。' + (d.mode === 'public' ? '更换后页面会跳转到新地址。' : ''), confirm: '更换', danger: true }))) return;
    const r = await act(name, params);
    if (!r.ok) { setError(r.message); return; }
    setError('');
    if (r.data && r.data.self) location.href = r.data.path;
    else if (r.data && r.data.path) setPath(r.data.path.replace(/^\/aether\/|\/$/g, ''));
  };
  return (
    <div class="public-entry">
      <CopyField value={d.publicUrl} label="公网管理入口" />
      <div class="path-edit">
        <span class="path-affix">/aether/</span>
        <input class="input input-sm mono" aria-label="入口路径" value={path} maxLength={64} spellcheck={false} onInput={e => setPath(e.currentTarget.value.trim())} />
        <span class="path-affix">/</span>
        <Button size="sm" disabled={!path || path === current} onClick={() => apply('public-path', { path }, '入口路径将改为 /aether/' + path + '/。')}>保存路径</Button>
        <Button size="sm" variant="ghost" icon="refresh" onClick={() => apply('public-rotate', {}, '将生成新的随机路径。')}>随机生成</Button>
      </div>
      {error ? <div class="field-error" role="alert">{error}</div> : <div class="row-desc">路径可以自定义（4–64 位字母、数字、- 或 _），也可以随机生成；越难猜越安全。会话空闲 2 小时或登录 12 小时后失效，同一来源连续失败 5 次锁定 15 分钟。</div>}
    </div>
  );
}

/** 订阅默认的自动更新：时间与开关。输入完（按回车或离开输入框）自动保存，写法有误时不保存。auto 为接口中的 autoDefault。 */
function AutoUpdateRow({ auto }) {
  const [cron, setCron] = useState(auto.cron);
  const save = () => {
    const expr = cron.trim();
    if (expr !== auto.cron && !cronProblem(expr)) act('auto-update-default', { cron: expr });
  };
  return (
    <Row wrap title="订阅默认自动更新" desc={auto.on ? <CronInfo id="st-cron" value={cron} offset={auto.offset} /> : '「跟随全局」的订阅只手动更新'}
      end={<>
        {auto.on && <CronInput id="st-cron" value={cron} onChange={setCron} onCommit={save} />}
        <Switch ariaLabel="订阅默认自动更新" checked={auto.on} onChange={v => act('auto-update-default', { enabled: v })} />
      </>} />
  );
}

function shortUa(ua) {
  const m = /(Edg|Chrome|Firefox|Version)\/(\d+)/.exec(ua || '');
  const browser = !m ? '' : m[1] === 'Version' ? 'Safari ' + m[2] : m[1] === 'Edg' ? 'Edge ' + m[2] : m[1] + ' ' + m[2];
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return [browser, os].filter(Boolean).join('，') || ua || '未知设备';
}

export function Settings() {
  const res = useResource('settings');
  const [dialog, setDialog] = useState(null);
  return (
    <>
      <PageHead title="设置" />
      <Loading res={res}>{d => (
        <>
          <Section title="订阅与导出">
            <div class="panel">
              <AutoUpdateRow auto={d.autoDefault} />
              <Row title="导出含私钥的节点" desc="WireGuard 与 SSH 节点的配置包含私钥或登录密码，默认不导出给其他客户端。"
                end={<Switch ariaLabel="导出含私钥的节点" checked={d.exportSecrets} onChange={v => act('secrets', { enabled: v })} />} />
            </div>
          </Section>
          <Section title="安全">
            <div class="panel">
              <Row title="公网管理入口" desc={d.host
                ? '开启后可在其他设备上经反向代理以 HTTPS 访问管理页，入口路径可自定义或随机生成，使用管理密钥登录。默认关闭。'
                : '需要先在模块参数中填写 host（订阅域名）。'}
                end={<Switch ariaLabel="公网管理入口" checked={d.publicEnabled} disabled={!d.host} onChange={async v => {
                  if (!v && !(await confirmDialog({ title: '关闭公网管理入口？', text: d.mode === 'public' ? '你正在通过公网入口访问，关闭后当前页面将无法继续使用，只能从本机入口管理。' : '入口地址会立即失效，所有公网登录会话一并注销。', confirm: '关闭', danger: true }))) return false;
                  const r = await act('public-admin', { enabled: v });
                  if (r.data && r.data.self) location.reload();
                  return r;
                }} />}>
                {d.publicEnabled && d.publicUrl && <PublicEntry d={d} />}
              </Row>
              <Row title="两步验证" desc="公网登录时额外输入验证器应用中的 6 位验证码。"
                end={d.totp
                  ? <><Pill kind="ok">已开启</Pill><Button size="sm" onClick={() => setDialog('totp-off')}>关闭</Button></>
                  : <Button size="sm" variant="primary" onClick={() => setDialog('totp-on')}>开启</Button>} />
            </div>
          </Section>
          <Section title="登录会话" note={d.sessions.length ? d.sessions.length + ' 个' : ''}
            actions={d.sessions.length ? <Button size="sm" variant="danger" onClick={async () => {
              if (await confirmDialog({ title: '注销所有会话？', text: MODE === 'public' ? '包括当前会话，你需要重新登录。' : '所有已登录的公网会话都需要重新登录。', confirm: '全部注销', danger: true })) {
                const r = await act('session-revoke-all');
                if (r.data && r.data.self) location.reload();
              }
            }}>全部注销</Button> : null}>
            <div class="panel">
              {d.sessions.length ? d.sessions.map(s => (
                <Row key={s.id} title={<>{shortUa(s.ua)}{s.current && <span class="tag" style={{ marginLeft: '8px' }}>当前</span>}</>}
                  desc={<><span class="mono">{s.ip}</span>，{dateTime(s.created)} 登录，{ago(s.lastSeen)}活动</>}
                  end={<Button size="sm" onClick={async () => { const r = await act('session-revoke', { id: s.id }); if (r.data && r.data.self) location.reload(); }}>注销</Button>} />
              )) : <Row desc="没有已登录的公网会话。本机入口不需要登录。" />}
            </div>
          </Section>
          <Section title="关于">
            <div class="panel">
              <Row label="版本">Aether {d.version}</Row>
              <Row label="项目主页"><a href={d.homepage} target="_blank" rel="noopener noreferrer">{d.homepage.replace('https://', '')}</a></Row>
              <Row label="当前入口">{d.mode === 'public' ? '公网入口（已登录）' : '本机入口（aether.surge）'}</Row>
            </div>
          </Section>
          {dialog === 'totp-on' && <TotpSetup pending={d.totpPending} onClose={() => setDialog(null)} />}
          {dialog === 'totp-off' && <TotpDisable onClose={() => setDialog(null)} />}
        </>
      )}</Loading>
    </>
  );
}
