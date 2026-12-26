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
    <Modal isOpen={open} onOpenChange={setOpen}>
      <Modal.Backdrop variant="opaque">
        <Modal.Container className="max-w-[740px]" scroll="inside">
          <Modal.Dialog
            aria-label="Tally 用量小票"
            className="flex min-h-0 w-[min(740px,calc(100vw-2rem))] max-w-none flex-col overflow-hidden p-0 font-sans"
            style={{
              maxHeight: 'calc(100dvh - 4rem)',
            }}
          >
            <Modal.CloseTrigger aria-label="关闭小票" className="z-30 cursor-pointer" />
            <Modal.Body className="min-h-0 flex-1 overflow-hidden p-0">
              {open ? <UsageReceipt /> : null}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal>
  );
}
