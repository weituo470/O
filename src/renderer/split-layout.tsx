import { useRef, useState } from 'react';
import type { KeyboardEvent, PointerEvent } from 'react';

const min = 30, max = 72;
export function splitShare(value: number) {
  return Math.round(Math.max(min, Math.min(max, Number.isFinite(value) ? value : 45)));
}

export function WorkspaceFocusToggle({ focused, toggle }: { focused: boolean; toggle: () => void }) {
  const label = focused ? '恢复并排工作区' : '收起工作区，专注总管';
  return <button type="button" className="workspace-focus-toggle" onClick={toggle} title={label}
    aria-label={label} aria-controls="workspace-pane" aria-expanded={!focused}>
    <svg width="17" height="17" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.5" y="4" width="19" height="16" rx="3"/><path d="M8.5 4v16"/>
      <path d={focused ? 'm13 9 3 3-3 3' : 'm16 9-3 3 3 3'}/>
    </svg><span>{focused ? '恢复工作区' : '专注总管'}</span>
  </button>;
}

export function WorkspaceDivider({ share, onShare }: {
  share: number; onShare: (value: number, persist: boolean) => void;
}) {
  const drag = useRef<{ id: number; x: number; start: number; width: number } | null>(null);
  const [active, setActive] = useState(false);
  function start(e: PointerEvent<HTMLDivElement>) {
    if (!e.isPrimary || e.button !== 0 || drag.current) return;
    const width = e.currentTarget.parentElement?.getBoundingClientRect().width;
    if (!width) return;
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, x: e.clientX, start: share, width };
    setActive(true);
  }
  function move(e: PointerEvent<HTMLDivElement>, end: boolean) {
    const d = drag.current;
    if (!d || e.pointerId !== d.id) return;
    const value = splitShare(d.start + (d.x - e.clientX) / d.width * 100);
    if (end) {
      drag.current = null; setActive(false);
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onShare(value, end);
  }
  function cancel() {
    if (!drag.current) return;
    const initial = drag.current.start;
    drag.current = null; setActive(false); onShare(initial, false);
  }
  function key(e: KeyboardEvent<HTMLDivElement>) {
    let next: number;
    if (e.key === 'ArrowLeft') next = share + 2;
    else if (e.key === 'ArrowRight') next = share - 2;
    else if (e.key === 'Home') next = min;
    else if (e.key === 'End') next = max;
    else return;
    e.preventDefault(); onShare(splitShare(next), true);
  }
  return <div className="workspace-divider" role="separator" tabIndex={0} aria-label="调整总管宽度"
    aria-controls="steward-dock" aria-orientation="vertical" aria-valuenow={share} aria-valuemin={min}
    aria-valuemax={max} aria-valuetext={'总管占 ' + share + '%'} data-dragging={active}
    title="拖动调整总管宽度，或用左右方向键调整" onKeyDown={key} onPointerDown={start}
    onPointerMove={e => move(e, false)} onPointerUp={e => move(e, true)}
    onPointerCancel={cancel} onLostPointerCapture={cancel}/>;
}
