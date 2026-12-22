/**
 * 总览页的流向图：机场订阅 → 节点处理 → Surge [Proxy] → 各客户端订阅。
 * 节点是普通 HTML（可点击、可聚焦），连线由 SVG 按各节点的实际位置绘制；线宽随节点数量变化，
 * 样式表示该路状态：正常、异常、停用，以及尚未使用（还没有节点，或没有客户端拉取过）。
 * 页面首次打开时连线描绘一次，之后只有正常的连线上有数据粒子流动；系统开启「减少动态效果」时不播放动画。
 */
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { href } from '../lib/router.js';
import { ago } from '../lib/format.js';
import { pullText, subState, writeText } from '../lib/status.js';
import { SURGE_LOGO, CLIENT_LOGO } from './logos.js';

/** 订阅状态的提示级别 → 连线样式；其余级别按有没有节点区分。 */
const LINK = { off: 'off', bad: 'bad' };

let drawnOnce = false;

const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function Node({ to, cls, name, logo, count, unit, meta, metaBad, title, nodeRef }) {
  const body = (
    <>
      <div class="flow-name">{logo && <img class="flow-logo" src={logo} alt="" />}<span class="flow-name-text">{name}</span></div>
      {count != null && <div class="flow-count">{count}<small>{unit}</small></div>}
      {meta && <div class={'flow-meta' + (metaBad ? ' bad' : '')} title={title || meta}>{meta}</div>}
    </>
  );
  return to
    ? <a class={'flow-node ' + (cls || '')} href={to} ref={nodeRef}>{body}</a>
    : <div class={'flow-node ' + (cls || '')} ref={nodeRef}>{body}</div>;
}

export function FlowDiagram({ data }) {
  const { subs, pipeline, targets, publish } = data;
  const box = useRef(null);
  const refs = useRef({});
  const [paths, setPaths] = useState([]);
  const [draw] = useState(() => !drawnOnce);
  const reg = key => el => { if (el) refs.current[key] = el; else delete refs.current[key]; };

  const active = subs.filter(s => s.enabled);
  const input = active.reduce((a, s) => a + s.nodes, 0);
  const max = Math.max(1, ...subs.map(s => s.nodes));
  const failing = publish.state === 'failing';

  const links = (subs.length ? [] : [{ from: 's:none', to: 'hub', w: 1.5, kind: 'off' }]).concat(subs.map(s => ({ from: 's:' + s.id, to: 'hub', w: 1.5 + 3 * (s.nodes / max), kind: LINK[subState(s)[0]] || (s.nodes ? 'ok' : 'idle') })))
    .concat([{ from: 'hub', to: 'surge', w: 3.5, kind: pipeline.error ? 'bad' : pipeline.written ? 'ok' : 'idle' }])
    .concat(targets.map(t => ({ from: 'surge', to: 't:' + t.id, w: 2, kind: failing ? 'bad' : t.pull ? 'ok' : 'idle' })));

  useLayoutEffect(() => {
    const measure = () => {
      if (!box.current) return;
      const b = box.current.getBoundingClientRect();
      const out = [];
      for (const l of links) {
        const a = refs.current[l.from], c = refs.current[l.to];
        if (!a || !c) continue;
        const r1 = a.getBoundingClientRect(), r2 = c.getBoundingClientRect();
        const x1 = r1.right - b.left, y1 = r1.top + r1.height / 2 - b.top;
        const x2 = r2.left - b.left, y2 = r2.top + r2.height / 2 - b.top;
        const dx = (x2 - x1) / 2;
        out.push({ d: 'M' + x1 + ' ' + y1 + 'C' + (x1 + dx) + ' ' + y1 + ' ' + (x2 - dx) + ' ' + y2 + ' ' + x2 + ' ' + y2, w: l.w, kind: l.kind, key: l.from + '>' + l.to, stage: l.from === 'hub' ? 1 : l.from === 'surge' ? 2 : 0 });
      }
      setPaths(out);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box.current);
    return () => ro.disconnect();
  }, [JSON.stringify(links)]);

  const svg = useRef(null);
  useLayoutEffect(() => {
    if (!draw || !svg.current) return;
    svg.current.querySelectorAll('path.link').forEach(p => p.style.setProperty('--len', String(Math.ceil(p.getTotalLength()))));
    if (paths.length) drawnOnce = true;
  }, [paths]);

  return (
    <div class="flow" ref={box}>
      <svg class={'flow-svg' + (draw ? ' draw' : '')} ref={svg} aria-hidden="true">
        {paths.map(p => <path key={p.key} d={p.d} class={'link ' + p.kind} stroke-width={p.w} />)}
        {!calm() && paths.filter(p => p.kind === 'ok').map(p => (
          <circle key={'f' + p.key} r={p.stage === 1 ? 3 : 2.5} class="particle">
            <animateMotion dur={(p.stage === 1 ? 1.8 : 2.8) + 's'} begin={(p.stage * 0.7) + 's'} repeatCount="indefinite" path={p.d} />
          </circle>
        ))}
      </svg>
      <div class="flow-cols">
        <div class="flow-col" aria-label="机场订阅">
          {subs.length ? subs.map(s => {
            const [level, text] = subState(s);
            return (
              <Node key={s.id} nodeRef={reg('s:' + s.id)} to={href('subscriptions', s.id)} cls={s.enabled ? '' : 'dim'} name={s.name}
                count={s.nodes} unit="个节点" meta={level === 'ok' ? ago(s.at) + '更新' : text} metaBad={level === 'bad'} />
            );
          }) : <Node nodeRef={reg('s:none')} to={href('subscriptions', { add: '' })} name="添加机场订阅" meta="从这里开始" />}
        </div>
        <div class="flow-col">
          <Node nodeRef={reg('hub')} to={href('processing')} cls="hub" name="节点处理" count={input} unit="个输入"
            meta={pipeline.globalOps ? '全局规则 ' + pipeline.globalOps + ' 条' : '未设全局规则'} />
        </div>
        <div class="flow-col">
          <Node nodeRef={reg('surge')} to={href('subscriptions')} cls="surge" logo={SURGE_LOGO} name="Surge" count={pipeline.written} unit="个节点"
            meta={writeText(pipeline)} metaBad={!!pipeline.error} />
        </div>
        <div class="flow-col" aria-label="客户端订阅">
          {targets.map(t => (
            <Node key={t.id} nodeRef={reg('t:' + t.id)} to={href('clients')} cls={'compact' + (t.pull ? '' : ' idle')} logo={CLIENT_LOGO[t.id]} name={t.title}
              meta={failing ? '未更新' : t.pull ? ago(t.pull.at) : '未拉取'} metaBad={failing} title={failing ? '最新更改未通过校验，仍在使用上一版本' : pullText(t)} />
          ))}
        </div>
      </div>
    </div>
  );
}
