/** 右下角的操作结果提示。 */
let listener = null;
let seq = 0;

export function toast(message, kind = 'ok') {
  if (listener && message) listener({ id: ++seq, message, kind });
}

export function onToast(f) { listener = f; }
