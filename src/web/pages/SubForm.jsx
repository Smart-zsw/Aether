/** 添加或编辑机场订阅的抽屉。 */
import { useState } from 'preact/hooks';
import { UA_PRESETS, AUTO_UA, CUSTOM_UA } from '../../subscriptions/ua.js';
import { act } from '../lib/api.js';
import { navigate } from '../lib/router.js';
import { Button, Field, Segmented, Switch } from '../components/ui.jsx';
import { toast } from '../lib/toast.js';
import { Modal } from '../components/overlay.jsx';

/** 手动设置的流量与到期 → 表单初值。指定日期时用保存的日期原文（YYYY-MM-DD）。 */
function manualForm(m) {
  return {
    manualTotal: m && m.total ? String(Math.round((m.total / 1073741824) * 100) / 100) : '',
    manualExpire: !m || !m.expire ? 'auto' : m.expire === 'never' ? 'never' : 'date',
    manualDate: (m && m.date) || '',
  };
}

/** 批量添加的每一行：「名称 | 地址」或只有地址（以域名作名称）。 */
function parseBatch(text) {
  return String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
    const i = l.indexOf('|');
    const name = i > 0 ? l.slice(0, i).trim() : '';
    const url = (i > 0 ? l.slice(i + 1) : l).trim();
    const host = (/^https?:\/\/([^/:?#]+)/i.exec(url) || [])[1] || url;
    return { name: name || host.replace(/^(www|api|sub)\./, '').split('.')[0], url };
  });
}

const PRESET_OPTIONS = [[AUTO_UA, '自动（推荐）']].concat(UA_PRESETS.map(([id, label]) => [id, '固定为 ' + label]), [[CUSTOM_UA, '自定义 User-Agent']]);

/** 每日自动更新的三种设置：跟随全局（null）、开启、关闭。autoDefault 为当前的全局默认。 */
function AutoUpdatePick({ value, autoDefault, onChange }) {
  const key = value === true ? 'on' : value === false ? 'off' : 'follow';
  return (
    <Segmented label="每天 1:00 自动更新" value={key} onChange={k => onChange(k === 'on' ? true : k === 'off' ? false : null)}
      options={[['follow', '跟随全局（当前：' + (autoDefault ? '开启' : '关闭') + '）'], ['on', '开启'], ['off', '关闭']]} />
  );
}

/**
 * sub 为现有订阅（含 sample：一个节点原名，用于前缀示例；autoUpdateSetting 为订阅自身的自动更新设置）；新增时为 null。
 * autoDefault 为设置中的「订阅默认每日自动更新」。
 */
export function SubForm({ sub, autoDefault, onClose }) {
  const isNew = !sub;
  const [f, setF] = useState(() => ({
    name: sub ? sub.name : '', url: '', uaPreset: sub ? sub.uaPreset : AUTO_UA, ua: sub ? sub.ua : '',
    tagMode: !sub || sub.tag == null ? 'default' : sub.tag === '' ? 'none' : 'custom', tag: sub && sub.tag ? sub.tag : '',
    autoUpdate: sub ? sub.autoUpdateSetting : null, enabled: sub ? sub.enabled : true,
    ...manualForm(sub && sub.manual),
  }));
  const [error, setError] = useState('');
  const [mode, setMode] = useState('single');
  const [batch, setBatch] = useState('');
  const batchItems = parseBatch(batch);
  const set = (k, v) => setF(o => Object.assign({}, o, { [k]: v }));
  const tagText = f.tagMode === 'none' ? '' : f.tagMode === 'custom' ? f.tag : f.name || '名称';
  const sample = (sub && sub.sample) || '🇭🇰 香港 01';

  const submitBatch = async () => {
    setError('');
    if (!batchItems.length) { setError('每行填写一个订阅：「名称 | 地址」或只填地址'); return; }
    const failed = [];
    for (const it of batchItems) {
      const r = await act('sub-add', Object.assign({}, f, { name: it.name, url: it.url, tagMode: f.tagMode === 'custom' ? 'default' : f.tagMode }), { silent: true });
      if (!r.ok && !(r.data && r.data.id)) failed.push(it.name + '：' + r.message);
    }
    if (failed.length) { setError(failed.join('；')); toast('有 ' + failed.length + ' 个订阅未添加', 'bad'); }
    else { toast('已添加 ' + batchItems.length + ' 个订阅'); onClose(); }
  };

  const submit = async e => {
    if (e) e.preventDefault();
    if (isNew && mode === 'batch') return submitBatch();
    setError('');
    const r = await act(isNew ? 'sub-add' : 'sub-save', Object.assign({ id: sub && sub.id }, f));
    if (r.ok || (r.data && r.data.id)) {
      onClose();
      if (isNew && r.data && r.data.id) navigate('subscriptions', r.data.id);
    } else setError(r.message);
  };

  return (
    <Modal icon={isNew ? 'plus' : 'edit'} title={isNew ? '添加机场订阅' : '编辑「' + sub.name + '」'} onClose={onClose} error={error}
      footer={<><Button onClick={onClose}>取消</Button><Button variant="primary" onClick={submit}>{!isNew ? '保存' : mode === 'batch' ? '添加 ' + batchItems.length + ' 个订阅' : '添加并下载'}</Button></>}>
      {isNew && <div class="form-mode"><Segmented label="添加方式" value={mode} onChange={setMode} options={[['single', '单个添加'], ['batch', '批量添加']]} /></div>}
      {isNew && mode === 'batch' ? (
        <div class="form">
          <Field label="订阅列表" id="sf-batch" full hint="每行一个：「名称 | 订阅地址」，或只填地址（以域名命名）。其余设置使用下方的默认值，添加后可逐个修改。">
            <textarea id="sf-batch" class="textarea" rows={7} value={batch} onInput={e => setBatch(e.currentTarget.value)}
              placeholder={'Nebula | https://example.com/sub?token=…\nhttps://another.example.net/api/sub'} />
          </Field>
          {batchItems.length > 0 && (
            <div class="full panel batch-preview">
              {batchItems.map((it, i) => <div key={i} class="row"><div class="row-main"><div class="row-title">{it.name}</div><div class="row-desc mono">{it.url}</div></div></div>)}
            </div>
          )}
          <div class="full panel">
            <div class="row"><div class="row-main"><div class="row-title">每天 1:00 自动更新</div>
              <div class="sub-auto"><AutoUpdatePick value={f.autoUpdate} autoDefault={autoDefault} onChange={v => set('autoUpdate', v)} /></div></div></div>
          </div>
        </div>
      ) : (
      <form class="form" onSubmit={submit}>
        <Field label="名称" id="sf-name" hint="用于区分机场，默认也作为节点名称的前缀">
          <input id="sf-name" class="input" value={f.name} maxLength={40} placeholder="例如 Nebula" onInput={e => set('name', e.currentTarget.value)} required />
        </Field>
        <Field label="下载身份" id="sf-ua" hint="「自动」会依次尝试多种客户端身份，直到拿到节点，并记住成功的那种；订阅地址是哪种客户端的格式都可以">
          <select id="sf-ua" class="select" value={f.uaPreset} onChange={e => set('uaPreset', e.currentTarget.value)}>
            {PRESET_OPTIONS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        </Field>
        {f.uaPreset === CUSTOM_UA && (
          <Field label="自定义 User-Agent" id="sf-uacustom" full>
            <input id="sf-uacustom" class="input mono" value={f.ua} placeholder="例如 clash-verge/v2.4.0" onInput={e => set('ua', e.currentTarget.value)} />
          </Field>
        )}
        <Field label="订阅地址" id="sf-url" full hint={isNew ? '机场提供的订阅地址；Clash、Base64、节点链接、Surge、Quantumult X、Loon、sing-box 等格式都能识别' : '当前：' + sub.url + '。留空则保持不变'}>
          <input id="sf-url" class="input mono" type="url" value={f.url} placeholder={isNew ? 'https://' : '留空则保持不变'} onInput={e => set('url', e.currentTarget.value)} required={isNew} />
        </Field>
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
          <div class="row"><div class="row-main"><div class="row-title">每天 1:00 自动更新</div>
            <div class="row-desc">关闭后只在手动点击「更新」时下载；跟随全局时按「设置」中的默认</div>
            <div class="sub-auto"><AutoUpdatePick value={f.autoUpdate} autoDefault={autoDefault} onChange={v => set('autoUpdate', v)} /></div></div></div>
          <div class="row"><div class="row-main"><div class="row-title">启用</div><div class="row-desc">停用后该机场的节点从 Surge 中移除，设置保留</div></div>
            <div class="row-end"><Switch ariaLabel="启用" checked={f.enabled} onChange={v => set('enabled', v)} /></div></div>
        </div>
        <button type="submit" hidden />
      </form>
      )}
    </Modal>
  );
}
