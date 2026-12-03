/** 客户端与 Surge 的图标素材（构建时内嵌为 data URL）。 */
import surge from '../assets/surge.png';
import mihomo from '../assets/mihomo.png';
import link from '../assets/link.svg';

export const SURGE_LOGO = surge;
export const CLIENT_LOGO = { surge, clash: mihomo, v2ray: link };
