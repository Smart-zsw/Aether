/**
 * 订阅内容解析入口：自动识别格式并解析为节点列表。
 *
 * 识别顺序：sing-box JSON → Clash YAML → 含 [Proxy] / [server_local] 段的完整配置 → Base64 编码 → 逐行
 * （节点链接、Quantumult X、Loon、Surge 写法可以混在同一份订阅里）。
 * 返回 {format, nodes, errors, infoLines, hosts}：nodes 为规范化后的节点；errors 为 [{line, text, reason}]，不会因单个节点出错而整体失败；
 * infoLines 为 Surge 写法 [Panel] 中订阅信息类面板的文字，hosts 为节点专用解析（见 extras.js），只在 Clash 与 Surge 写法的订阅中出现。
 */
import { decodeBase64, looksLikeBase64 } from '../../util/base64.js';
import { isComment, lines } from '../../util/text.js';
import { splitSections } from '../../surge/parse.js';
import { normalizeNode, NodeError } from '../model.js';
import { isClashYaml, parseClashYaml } from './clash.js';
import { isSingBoxJson, parseSingBox } from './singbox.js';
import { parseUriNode } from './uri.js';
import { isLoonLine, parseLoonLine } from './loon.js';
import { isQuantumultXLine, parseQuantumultXLine } from './quantumult-x.js';
import { parseSurgeLine } from './surge.js';
import { clashHosts, panelLines, surgeHosts } from './extras.js';

const MAX_DEPTH = 3;
const snippet = s => { const t = String(s).trim(); return t.length > 80 ? t.slice(0, 77) + '…' : t; };

function finish(result, raw, where, text) {
  if (raw == null) return;
  if (raw.error) { result.errors.push({ line: where, text: snippet(raw.name || text || ''), reason: raw.error }); return; }
  // 解析器交来的对象用完即弃，规范化时直接在它上面修改，省去深拷贝（大订阅的每个节点都会经过这里）
  try { result.nodes.push(normalizeNode(raw, { owned: true })); }
  catch (e) { result.errors.push({ line: where, text: snippet(raw.name || text || ''), reason: e instanceof NodeError ? e.message : String(e.message || e) }); }
}

/** 解析一行（节点链接、Quantumult X、Loon 或 Surge 写法）。返回节点对象、null（非节点行）或抛出。 */
function parseLine(line) {
  const t = line.trim();
  if (/^[a-z0-9+.-]+:\/\//i.test(t)) {
    const n = parseUriNode(t);
    if (n === null) throw new Error('不支持的链接协议 ' + t.split(':')[0]);
    return n;
  }
  if (isQuantumultXLine(t)) return parseQuantumultXLine(t);
  if (/^("(?:[^"\\]|\\.)*"|[^=]+)\s*=\s*[a-z0-9-]+\s*,/i.test(t)) return isLoonLine(t) ? parseLoonLine(t) : parseSurgeLine(t);
  return null;
}

export function parseSubscription(input, depth = 0) {
  const text = String(input || '').replace(/^﻿/, '');
  const result = { format: 'unknown', nodes: [], errors: [] };
  const trimmed = text.trim();
  if (!trimmed) return result;

  if (isSingBoxJson(trimmed)) {
    result.format = 'sing-box';
    for (const item of parseSingBox(trimmed).items) finish(result, item, null);
    return result;
  }
  if (isClashYaml(text)) {
    result.format = 'clash';
    const { items, doc } = parseClashYaml(text);
    items.forEach((item, i) => finish(result, item, 'proxies[' + i + ']', item && item.name));
    result.hosts = clashHosts(doc, result.nodes);
    return result;
  }
  let body = text, sections = null;
  if (/^\s*\[(Proxy|server_local)\]\s*$/mi.test(text)) {
    const s = splitSections(text);
    body = s.Proxy || s.server_local || '';
    result.format = s.Proxy ? 'surge-profile' : 'quantumult-x-profile';
    if (s.Proxy) sections = s;
  } else if (!/:\/\//.test(trimmed) && looksLikeBase64(trimmed) && depth < MAX_DEPTH) {
    const decoded = decodeBase64(trimmed);
    if (decoded && /[\x20-\x7e]/.test(decoded)) {
      const inner = parseSubscription(decoded, depth + 1);
      inner.format = 'base64/' + inner.format;
      return inner;
    }
  }
  const all = lines(body);
  let any = false;
  all.forEach((ln, i) => {
    if (isComment(ln)) return;
    try {
      const n = parseLine(ln);
      if (n === null) return;
      any = true;
      finish(result, n, i + 1, ln);
    } catch (e) {
      any = true;
      result.errors.push({ line: i + 1, text: snippet(ln), reason: String(e.message || e) });
    }
  });
  if (result.format === 'unknown' && any) result.format = 'lines';
  if (sections) Object.assign(result, { infoLines: panelLines(sections.Panel), hosts: surgeHosts(sections, result.nodes) });
  return result;
}
