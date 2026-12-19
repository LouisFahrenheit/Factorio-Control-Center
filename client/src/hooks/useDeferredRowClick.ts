import { useCallback, useEffect, useRef, type MouseEvent } from 'react';

export const DEFAULT_ROW_CLICK_DELAY_MS = 200;

/**
 * Defers a row's single left-click action briefly so a double-click or right-click
 * cancels it cleanly without flashing a context menu before opening a modal/page.
 */
export function useDeferredRowClick<
  TItem,
  TEl extends HTMLElement = HTMLElement,
>(
  onSingleClick: (item: TItem, el: TEl, ev: MouseEvent<TEl>) => void,
  delayMs = DEFAULT_ROW_CLICK_DELAY_MS,
) {
  const timerRef = useRef<number | null>(null);

  const cancelPendingClick = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => cancelPendingClick, [cancelPendingClick]);

  const handleRowClick = useCallback(
    (item: TItem, el: TEl, ev: MouseEvent<TEl>) => {
      ev.stopPropagation();
      cancelPendingClick();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        onSingleClick(item, el, ev);
      }, delayMs);
    },
    [cancelPendingClick, onSingleClick, delayMs],
  );

  const handleRowContextMenu = useCallback(
    (item: TItem, el: TEl, ev: MouseEvent<TEl>) => {
      ev.preventDefault();
      ev.stopPropagation();
      cancelPendingClick();
      onSingleClick(item, el, ev);
    },
    [cancelPendingClick, onSingleClick],
  );

  return {
    handleRowClick,
    handleRowContextMenu,
    cancelPendingClick,
  };
}
