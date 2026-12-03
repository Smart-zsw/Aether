/**
 * 公网入口的登录页：服务端直接输出，不需要脚本；与管理页共用样式文件。
 */
import { VERSION } from '../version.js';

export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function loginPage({ cssHref, iconHref, error, needCode }) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="color-scheme" content="light dark"><meta name="referrer" content="same-origin"><title>登录 · Aether</title>' +
    '<link rel="icon" href="' + esc(iconHref) + '"><link rel="stylesheet" href="' + esc(cssHref) + '"></head>' +
    '<body class="login-body"><main class="login">' +
    '<div class="login-mark"><img src="' + esc(iconHref) + '" alt="" width="44" height="44"></div>' +
    '<h1 class="login-title">登录 Aether</h1><p class="login-sub">使用模块参数中的管理密钥</p>' +
    (error ? '<p class="login-error" role="alert">' + esc(error) + '</p>' : '') +
    '<form method="post" action="login" class="login-form">' +
    '<label class="field"><span class="field-label">管理密钥</span><input class="input" type="password" name="password" autocomplete="current-password" required autofocus></label>' +
    (needCode ? '<label class="field"><span class="field-label">两步验证码</span><input class="input mono" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required></label>' : '') +
    '<button class="btn btn-primary btn-block">登录</button></form>' +
    '<p class="login-foot">Aether ' + esc(VERSION) + '</p></main></body></html>';
}
