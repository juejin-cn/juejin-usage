import { useEffect, useState } from 'react';
import { Modal } from '@heroui/react';
import { OPEN_SHARE_EVENT } from '@/lib/shell-events';
import { UsageReceipt } from './UsageReceipt';

/** Panel-side shell around the shared receipt (HeroUI modal primitives). */
export function UsageReceiptModal() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const handleOpen = () => setOpen(true);
    window.addEventListener(OPEN_SHARE_EVENT, handleOpen);
    return () => window.removeEventListener(OPEN_SHARE_EVENT, handleOpen);
  }, []);

  return (
    <Modal.Backdrop isOpen={open} onOpenChange={setOpen} variant="opaque">
      <Modal.Container scroll="inside" size="lg">
        <Modal.Dialog
          aria-label="掘金用量小票"
          className="flex min-h-0 flex-col overflow-hidden font-sans"
          style={{
            width: 740,
            maxWidth: 'calc(100vw - 2rem)',
            maxHeight: 'calc(100dvh - 5rem)',
          }}
        >
          <Modal.CloseTrigger aria-label="关闭小票" />
          <Modal.Body className="min-h-0 flex-1 overflow-hidden p-0">
            {open ? <UsageReceipt /> : null}
          </Modal.Body>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}
