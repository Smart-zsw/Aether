/** 输入法正在组字（Safari 以 keyCode 229 表示）：这时的回车、Esc 由输入法处理，页面不响应。 */
export const composing = e => e.isComposing || e.keyCode === 229;
