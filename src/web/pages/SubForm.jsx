/** 添加或编辑机场订阅的弹窗。 */
import { useState } from 'preact/hooks';
import { UA_PRESETS, AUTO_UA, CUSTOM_UA } from '../../subscriptions/ua.js';
import { act } from '../lib/api.js';
import { useBusy } from '../lib/hooks.js';
import { navigate } from '../lib/router.js';
import { CronInfo, CronInput, cronProblem } from '../components/CronInput.jsx';
import { cronText } from '../../shared/cron.js';
import { Button, Field, Row, Segmented, Switch } from '../components/ui.jsx';
import { toast } from '../lib/toast.js';
import { Modal, useGuardedClose } from '../components/overlay.jsx';
import { Icon } from '../components/icons.jsx';

/** 手动设置的流量与到期 → 表单初值。指定日期时用保存的日期原文（YYYY-MM-DD）。 */
function manualForm(m) {
  return {
    manualTotal: m && m.total ? String(Math.round((m.total / 1073741824) * 100) / 100) : '',
    manualExpire: !m || !m.expire ? 'auto' : m.expire === 'never' ? 'never' : 'date',
    manualDate: (m && m.date) || '',
  };
}

/** 由订阅地址的域名得到默认名称，如 https://sub.nebula.example.com/… → nebula；不是完整网址或域名是 IP 时为空。 */
function nameFromUrl(url) {
  const host = (/^https?:\/\/([^/:?#]+)/i.exec(url.trim()) || [])[1] || '';
  return /^[\d.]+$/.test(host) ? '' : host.replace(/^(www|api|sub)\./, '').split('.')[0];
}

/** 每行「名称 | 订阅地址 | 官网」，官网可省略；只有订阅地址时以域名作名称。 */
function parseBatch(text) {
  return String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const [first, second, ...rest] = l.split('|').map(v => v.trim());
    const url = second ?? first;
    const name = second == null ? '' : first;
    return { name: name || nameFromUrl(url) || url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0], url, website: rest.join('|'), line: l };
  });
}

const PRESET_OPTIONS = [[AUTO_UA, '自动（推荐）']].concat(UA_PRESETS.map(([id, label]) => [id, '固定为 ' + label]), [[CUSTOM_UA, '自定义 User-Agent']]);

/** 自动更新的三种设置：跟随全局（null）、自定义时间（cron 表达式）、关闭（false）。autoDefault 为接口中的全局默认。 */
function AutoUpdateRow({ value, autoDefault, onChange }) {
  const key = value === false ? 'off' : value == null ? 'follow' : 'custom';
  const desc = key === 'custom' ? <CronInfo id="sf-cron" value={value} offset={autoDefault.offset} brief />
    : key === 'follow' && autoDefault.on ? cronText(autoDefault.cron) : '只手动更新';
  return (
    <Row title="自动更新" desc={desc}
      end={<Segmented size="sm" label="自动更新" value={key} onChange={k => k !== key && onChange(k === 'off' ? false : k === 'follow' ? null : autoDefault.cron)}
        options={[['follow', '跟随全局'], ['custom', '自定义'], ['off', '关闭']]} />}
      below={key === 'custom' && <CronInput id="sf-cron" value={value} onChange={onChange} />} />
  );
}

/**
 * sub 为现有订阅（含 sample：一个节点原名，用于前缀示例；autoUpdateSetting 为订阅自身的自动更新设置）；新增时为 null。
 * autoDefault 为设置中的「订阅默认自动更新」：{on, cron, offset}。
 */
export function SubForm({ sub, autoDefault, onClose }) {
  const isNew = !sub;
  const [f, setF] = useState(() => ({
    name: sub ? sub.name : '', url: '', website: sub?.website || '', uaPreset: sub ? sub.uaPreset : AUTO_UA, ua: sub ? sub.ua : '',
    tagMode: !sub || sub.tag == null ? 'default' : sub.tag === '' ? 'none' : 'custom', tag: sub && sub.tag ? sub.tag : '',
    autoUpdate: sub ? sub.autoUpdateSetting : null, enabled: sub ? sub.enabled : true,
    ...manualForm(sub && sub.manual),
  }));
  const [error, setError] = useState('');
  const [mode, setMode] = useState('single');
  const [batch, setBatch] = useState('');
  const close = useGuardedClose([f, batch.trim()], onClose);
  const batchItems = parseBatch(batch);
  const set = (k, v) => setF(o => Object.assign({}, o, { [k]: v }));
  // 名称还没有手动改过时，随地址自动填写
  const setUrl = url => setF(o => Object.assign({}, o, { url }, isNew && (!o.name || o.name === nameFromUrl(o.url)) ? { name: nameFromUrl(url) } : {}));
  const tagText = f.tagMode === 'none' ? '' : f.tagMode === 'custom' ? f.tag : f.name || '名称';
  const sample = (sub && sub.sample) || '🇭🇰 香港 01';

  const submitBatch = async () => {
    setError('');
    if (!batchItems.length) { setError('每行填写一个订阅：「名称 | 地址」或只填地址'); return; }
    const failed = [];
    // 逐个添加，最后一个完成后再刷新页面数据
    for (const [i, it] of batchItems.entries()) {
      const { name, url, website } = it;
      const r = await act('sub-add', { name, url, website, autoUpdate: f.autoUpdate }, { silent: true, refresh: i === batchItems.length - 1 });
      if (!r.ok && !(r.data && r.data.id)) failed.push([it, r.message]);
    }
    if (failed.length) {
      // 只留下未添加的，修改后再次提交时不会重复添加
      setBatch(failed.map(([it]) => it.line).join('\n'));
      setError(failed.map(([it, why]) => it.name + '：' + why).join('；'));
      toast('有 ' + failed.length + ' 个订阅未添加', 'bad');
    } else { toast('已添加 ' + batchItems.length + ' 个订阅'); onClose(); }
  };

  const [busy, submit] = useBusy(async () => {
    const problem = typeof f.autoUpdate === 'string' && cronProblem(f.autoUpdate);
    if (problem) { setError('更新时间：' + problem); return; }
    if (isNew && mode === 'batch') return submitBatch();
    setError('');
    const r = await act(isNew ? 'sub-add' : 'sub-save', Object.assign({ id: sub && sub.id }, f));
    if (r.ok || (r.data && r.data.id)) {
      onClose();
      if (isNew && r.data && r.data.id) navigate('subscriptions', r.data.id);
    } else setError(r.message);
  });

  const autoRow = <AutoUpdateRow value={f.autoUpdate} autoDefault={autoDefault} onChange={v => set('autoUpdate', v)} />;

  return (
    <Modal icon={isNew ? 'plus' : 'edit'} title={isNew ? '添加机场订阅' : '编辑「' + sub.name + '」'} onClose={close} error={error}
      footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" pending={busy} onClick={submit}>{!isNew ? '保存' : mode === 'batch' ? '添加 ' + batchItems.length + ' 个订阅' : '添加并下载'}</Button></>}>
      {isNew && <div class="form-mode"><Segmented label="添加方式" value={mode} onChange={setMode} options={[['single', '单个添加'], ['batch', '批量添加']]} /></div>}
      {isNew && mode === 'batch' ? (
        <div class="form">
          <Field label="订阅列表" id="sf-batch" full hint="每行一个「名称 | 订阅地址 | 机场官网」，官网选填。也可只填订阅地址，以域名命名。">
            <textarea id="sf-batch" class="textarea" rows={7} value={batch} onInput={e => setBatch(e.currentTarget.value)}
              placeholder={'Nebula | https://example.com/sub?token=… | https://example.com\nhttps://another.example.net/api/sub'} />
          </Field>
          {batchItems.length > 0 && (
            <div class="full panel batch-preview">
              {batchItems.map((it, i) => <Row key={i} title={it.name} desc={<span class="mono">{it.url}{it.website && <><br />官网 {it.website}</>}</span>} />)}
            </div>
          )}
          <div class="full panel">{autoRow}</div>
        </div>
      ) : (
      <form class="form" onSubmit={e => { e.preventDefault(); submit(); }}>
        <Field label="订阅地址" id="sf-url" full hint={isNew ? '机场提供的订阅地址；Clash、Base64、节点链接、Surge、Quantumult X、Loon、sing-box 等格式都能识别' : '当前：' + sub.url + '。留空则保持不变'}>
          <input id="sf-url" class="input mono" type="url" value={f.url} placeholder={isNew ? 'https://' : '留空则保持不变'} onInput={e => setUrl(e.currentTarget.value)} required={isNew} />
        </Field>
        <Field label="名称" id="sf-name" full hint="用于区分机场，默认也作为节点名称的前缀">
          <input id="sf-name" class="input" value={f.name} maxLength={40} placeholder="例如 Nebula" onInput={e => set('name', e.currentTarget.value)} required />
        </Field>
        <Field label="机场官网（选填）" id="sf-website" full hint="填写后可从订阅列表和详情页打开官网。请勿填写含令牌的订阅地址。">
          <input id="sf-website" class="input mono" type="url" value={f.website} placeholder="https://example.com" onInput={e => set('website', e.currentTarget.value)} />
        </Field>
        <details class="full disclosure" open={!isNew}>
          <summary><Icon name="chevronRight" size={14} />更多设置<span class="muted small">下载身份、机场标识、流量与到期、自动更新</span></summary>
          <div class="form">
            <Field label="下载身份" id="sf-ua" full hint="「自动」会依次尝试多种客户端身份，直到拿到节点，并记住成功的那种；订阅地址是哪种客户端的格式都可以">
              <select id="sf-ua" class="select" value={f.uaPreset} onChange={e => set('uaPreset', e.currentTarget.value)}>
                {PRESET_OPTIONS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
              </select>
            </Field>
            {f.uaPreset === CUSTOM_UA && (
              <Field label="自定义 User-Agent" id="sf-uacustom" full>
                <input id="sf-uacustom" class="input mono" value={f.ua} placeholder="例如 clash-verge/v2.4.0" onInput={e => set('ua', e.currentTarget.value)} />
              </Field>
            )}
            <Field label="机场标识" full hint="由全局规则「添加机场标识」加到节点名称中，用来区分多个机场的节点；格式可在节点处理中修改，删除该规则则都不加">
              <div><Segmented label="机场标识" value={f.tagMode} onChange={v => set('tagMode', v)} options={[['default', '使用名称'], ['custom', '自定义'], ['none', '不加']]} /></div>
              {f.tagMode === 'custom' && <input class="input" aria-label="自定义机场标识" maxLength={20} value={f.tag} placeholder="例如 FL" onInput={e => set('tag', e.currentTarget.value)} />}
              <div class="prefix-example">按默认格式，节点在 Surge 中显示为 <b>{tagText ? tagText + ' | ' : ''}{sample}</b></div>
            </Field>
            <Field label="总流量（GB）" id="sf-total" hint="留空则自动识别（下载时的响应头或剩余流量条目）">
              <input id="sf-total" class="input" inputmode="decimal" value={f.manualTotal} placeholder="自动识别" onInput={e => set('manualTotal', e.currentTarget.value.replace(/[^\d.]/g, ''))} />
            </Field>
            <Field label="到期时间" id="sf-expire" hint="识别不到到期时间时按长期有效显示">
              <div class="expire-pick">
                <select id="sf-expire" class="select" value={f.manualExpire} onChange={e => set('manualExpire', e.currentTarget.value)}>
                  <option value="auto">自动识别</option><option value="never">长期有效</option><option value="date">指定日期</option>
                </select>
                {f.manualExpire === 'date' && <input class="input" type="date" aria-label="到期日期" value={f.manualDate} onInput={e => set('manualDate', e.currentTarget.value)} />}
              </div>
            </Field>
            <div class="full panel">
              {autoRow}
              <Row title="启用" desc="停用后该机场的节点从 Surge 中移除，设置保留" end={<Switch ariaLabel="启用" checked={f.enabled} onChange={v => set('enabled', v)} />} />
            </div>
          </div>
        </details>
        <button type="submit" hidden />
      </form>
      )}
    </Modal>
  );
}
