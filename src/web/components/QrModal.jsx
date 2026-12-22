/** 二维码弹窗：显示订阅地址的二维码，可复制地址。 */
import { useState } from 'preact/hooks';
import { QrCode } from './data.jsx';
import { CopyButton } from './CopyButton.jsx';
import { Modal } from './overlay.jsx';
import { Button } from './ui.jsx';

export function QrButton({ title, text, size, variant, hint, iconOnly }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size={size} variant={variant} iconOnly={iconOnly} title={iconOnly ? '显示 ' + title + ' 二维码' : undefined} icon="qr" onClick={() => setOpen(true)}>二维码</Button>
      {open && (
        <Modal cls="qr-modal" icon="qr" title={'扫码导入 ' + title} onClose={() => setOpen(false)}>
          <div class="qr-frame"><QrCode text={text} size={208} /></div>
          <p class="muted small" style={{ margin: 0, textAlign: 'center' }}>{hint || '用手机相机或客户端扫描二维码导入'}</p>
          <div class="url-box" style={{ width: '100%' }} title={text}>{text}</div>
          <CopyButton variant="primary" text={text} label="复制链接" />
        </Modal>
      )}
    </>
  );
}
