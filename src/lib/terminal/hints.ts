/**
 * Controller for the starter-chips dock (`TerminalHints.astro`).
 * Pinned at the bottom of `.shell` by default; when unpinned, collapses out
 * of flex flow and reveals on bottom-edge hover or tap.
 */

export const HINTS_STORAGE_KEY = 'dotfile.suggest.v1';

export type HintPinOptions = {
  persist?: boolean;
  refit?: boolean;
  suppressHover?: boolean;
};

export type TerminalHintsHandle = {
  setPinned: (pinned: boolean, opts?: HintPinOptions) => void;
};

type MountHintsOptions = {
  onRun: (command: string) => void;
  onRefit: () => void;
  onFocusTerm: () => void;
  storage?: Storage | null;
};

export function mountTerminalHints({
  onRun,
  onRefit,
  onFocusTerm,
  storage = null,
}: MountHintsOptions): TerminalHintsHandle {
  const dock = document.getElementById('suggest-dock');
  const bar = document.getElementById('suggest');
  const peek = document.getElementById('suggest-peek') as HTMLButtonElement | null;
  const toggle = document.getElementById('suggest-toggle') as HTMLButtonElement | null;

  const isPinned = () => !dock?.classList.contains('is-unpinned');

  const setPinned = (pinned: boolean, opts: HintPinOptions = {}) => {
    if (!dock) return;
    dock.classList.toggle('is-unpinned', !pinned);
    dock.classList.toggle('is-suppressed', !pinned && Boolean(opts.suppressHover));
    dock.classList.remove('is-open');
    peek?.setAttribute('aria-expanded', 'false');
    if (toggle) {
      toggle.textContent = pinned ? 'hide hints' : 'pin';
    }
    if (opts.persist) {
      try {
        storage?.setItem(HINTS_STORAGE_KEY, pinned ? 'shown' : 'hidden');
      } catch {
        // storage disabled — hiding still applies to this visit
      }
    }
    if (opts.refit !== false) onRefit();
  };

  if (dock && bar) {
    if (storage?.getItem(HINTS_STORAGE_KEY) === 'hidden') {
      setPinned(false);
    }

    const shellEl = document.getElementById('shell');
    const clearSuppressed = () => dock.classList.remove('is-suppressed');
    shellEl?.addEventListener('mouseleave', clearSuppressed);
    shellEl?.addEventListener('mousemove', (event) => {
      if (!dock.classList.contains('is-suppressed')) return;
      const rect = shellEl.getBoundingClientRect();
      if (event.clientY < rect.bottom - 28) clearSuppressed();
    });

    bar.querySelectorAll('[data-run]').forEach((chip) => {
      chip.addEventListener('click', () => {
        onRun((chip as HTMLElement).dataset.run ?? '');
        dock.classList.remove('is-open');
        if (!isPinned()) dock.classList.add('is-suppressed');
        peek?.setAttribute('aria-expanded', 'false');
        onFocusTerm();
      });
    });

    toggle?.addEventListener('click', () => {
      const nextPinned = !isPinned();
      setPinned(nextPinned, { persist: true, suppressHover: !nextPinned });
      onFocusTerm();
    });

    peek?.addEventListener('click', () => {
      dock.classList.remove('is-suppressed');
      const open = dock.classList.toggle('is-open');
      peek.setAttribute('aria-expanded', open ? 'true' : 'false');
      if (open) {
        bar.querySelector<HTMLButtonElement>('[data-run]')?.focus();
      }
    });

    document.addEventListener('click', (event) => {
      if (!dock.classList.contains('is-open')) return;
      if (event.target instanceof Node && !dock.contains(event.target)) {
        dock.classList.remove('is-open');
        peek?.setAttribute('aria-expanded', 'false');
      }
    });
  }

  return { setPinned };
}
