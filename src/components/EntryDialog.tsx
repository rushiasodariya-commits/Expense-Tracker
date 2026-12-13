import { useState, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { ArrowLeft, X } from 'lucide-react';
import './editor.css';

import { useEntryViewport } from '../lib/hooks/useEntryViewport';

export function EntryDialog({ children, title, description, picker = false }: {
  children: ReactNode; title: string; description: string; picker?: boolean;
}) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useEntryViewport(element);
  return <Dialog.Portal>
    <Dialog.Overlay className="entry-overlay" />
    <Dialog.Content className={picker ? 'entry-panel entry-picker' : 'entry-panel expense-advanced-sheet'} ref={setElement}>
      <Dialog.Description className="sr-only">{description}</Dialog.Description>
      <header className="entry-heading">
        <Dialog.Close className="phase-icon-button" aria-label={picker ? 'Back' : 'Close'}>
          {picker ? <ArrowLeft size={21} aria-hidden /> : <X size={21} aria-hidden />}
        </Dialog.Close>
        <Dialog.Title>{title}</Dialog.Title>
      </header>
      {children}
    </Dialog.Content>
  </Dialog.Portal>;
}
