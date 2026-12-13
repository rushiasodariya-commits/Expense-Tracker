import { useLayoutEffect } from 'react';

// The Android keyboard can resize just the visual viewport. Size each dialog
// against that viewport and keep focused fields inside its own scroll area.
export function useEntryViewport(element: HTMLDivElement | null) {
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || !element) return;
    let frame = 0;
    const resize = () => {
      if (viewport.scale !== 1) return;
      element.style.setProperty('--entry-height', viewport.height + 'px');
      element.style.setProperty('--entry-top', viewport.offsetTop + 'px');
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active && element.contains(active) && active.matches('input,select,textarea')) {
          active.scrollIntoView({ block: 'nearest' });
        }
      });
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
      cancelAnimationFrame(frame);
    };
  }, [element]);
}
