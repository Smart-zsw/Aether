/** 客户端与 Surge 的图标素材（构建时内嵌为 data URL），CLIENT_LOGO 以客户端 id 为键。 */
import surge from '../assets/surge.png';
import clash from '../assets/clash.png';
import stash from '../assets/stash.png';
import shadowrocket from '../assets/shadowrocket.png';
import quantumultX from '../assets/quantumult-x.png';
import loon from '../assets/loon.png';
import surfboard from '../assets/surfboard.png';
import universal from '../assets/universal.svg';

export const SURGE_LOGO = surge;
export const CLIENT_LOGO = { surge, clash, stash, shadowrocket, 'quantumult-x': quantumultX, loon, surfboard, universal };
