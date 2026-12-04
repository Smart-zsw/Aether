/**
 * 下载机场订阅时使用的客户端身份（User-Agent）。机场与订阅转换服务通常按 User-Agent 决定返回的格式，
 * 有的只向部分客户端返回节点；Aether 能解析其中任意一种格式。
 *
 * 默认的「自动」依次尝试多种身份，拿到可用节点即停止，并记住成功的身份供下次优先使用；
 * 也可以固定为某一种身份或自定义 User-Agent。
 */
import { surgeUA } from '../runtime/env.js';

/**
 * [标识, 显示名称, User-Agent]，顺序即「自动」的尝试顺序；Surge 使用当前 Surge 自身的 User-Agent。
 * 「自动」最多尝试前 AUTO_LIMIT 种：部分机场会把短时间内来自多种客户端的请求视为共享链接而重置订阅。
 */
export const UA_PRESETS = [
  ['mihomo', 'Clash（mihomo 内核）', 'clash.meta'],
  ['shadowrocket', 'Shadowrocket', 'Shadowrocket/2070'],
  ['stash', 'Stash', 'Stash/3.1.1 Clash/1.11.0'],
  ['surge', 'Surge', null],
  ['v2rayn', 'v2rayN', 'v2rayN/7.13.8'],
  ['sing-box', 'sing-box', 'sing-box/1.12.0'],
  ['loon', 'Loon', 'Loon/3.2.9'],
  ['quantumult-x', 'Quantumult X', 'Quantumult%20X/1.5.5'],
];
export const AUTO_UA = 'auto';
export const CUSTOM_UA = 'custom';
export const DEFAULT_UA_PRESET = AUTO_UA;
const AUTO_LIMIT = 5;

const presetById = id => UA_PRESETS.find(p => p[0] === id);
const uaString = p => p[2] || surgeUA();

export const isUaPreset = id => id === AUTO_UA || id === CUSTOM_UA || !!presetById(id);
export const presetName = id => (id === AUTO_UA ? '自动' : id === CUSTOM_UA ? '自定义' : (presetById(id) || [0, id])[1]);

/** 订阅选择的身份；未设置或不是已知身份时为默认身份。 */
export function uaPresetOf(sub) {
  return sub.uaPreset && isUaPreset(sub.uaPreset) ? sub.uaPreset : DEFAULT_UA_PRESET;
}

/**
 * 本次下载依次尝试的身份：[[标识, User-Agent], …]。
 * 「自动」时把上次成功的身份（lastGood）排在最前；固定身份与自定义时只有一项。
 */
export function uaCandidates(sub, lastGood) {
  const id = uaPresetOf(sub);
  if (id === CUSTOM_UA) return [[CUSTOM_UA, sub.ua]];
  if (id !== AUTO_UA) return [[id, uaString(presetById(id))]];
  const first = presetById(lastGood);
  const order = UA_PRESETS.slice(0, AUTO_LIMIT);
  return (first ? [first] : []).concat(order.filter(p => p !== first)).map(p => [p[0], uaString(p)]);
}

/** 下载时首先使用的 User-Agent（用于显示）。 */
export const uaOf = (sub, lastGood) => uaCandidates(sub, lastGood)[0][1];
