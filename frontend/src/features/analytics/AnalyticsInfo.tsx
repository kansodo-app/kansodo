import { useId, useLayoutEffect, useRef, useState } from 'react';
import { Info } from 'lucide-react';
import type { Interval } from './metrics';

export function ReportTitle({
  title,
  info,
  interval,
  level: Heading = 'h3',
}: {
  title: string;
  info: string;
  interval?: Interval;
  level?: 'h2' | 'h3';
}) {
  return (
    <div className="report-title">
      <Heading>{title}</Heading>
      <AnalyticsInfo label={title} text={info} />
      {interval && <span className="report-interval">{interval}</span>}
    </div>
  );
}

export default function AnalyticsInfo({ label, text }: { label: string; text: string }) {
  const id = useId();
  const root = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  const [mode, setMode] = useState<'hover' | 'focus' | 'pinned' | null>(null);

  useLayoutEffect(() => {
    const anchor = root.current;
    const bubble = tip.current;
    if (!mode || !anchor || !bubble) return;
    const position = () => {
      const box = anchor.getBoundingClientRect();
      const width = bubble.offsetWidth;
      const left = Math.min(window.innerWidth - width - 12, box.left + (box.width - width) / 2);
      bubble.style.left = Math.max(12, left) - box.left + 'px';
      bubble.style.top =
        box.bottom + bubble.offsetHeight > window.innerHeight - 12 && box.top > bubble.offsetHeight
          ? 'auto'
          : '100%';
      bubble.style.bottom = bubble.style.top === 'auto' ? '100%' : 'auto';
    };
    const outside = (event: PointerEvent) => {
      if (!anchor.contains(event.target as Node)) setMode(null);
    };
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape') setMode(null);
    }
    position();
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [mode, text]);

  return (
    <span
      ref={root}
      className="report-info"
      onPointerEnter={(event) => {
        if (event.pointerType === 'mouse' && !mode) setMode('hover');
      }}
      onPointerLeave={() => {
        if (mode === 'hover') setMode(null);
      }}
    >
      <button
        type="button"
        aria-label={'About ' + label}
        aria-describedby={id}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) setMode('focus');
        }}
        onBlur={() => setMode(null)}
        onClick={() => setMode(mode === 'pinned' ? null : 'pinned')}
      >
        <Info size={15} aria-hidden="true" />
      </button>
      <span ref={tip} hidden={!mode} role="tooltip" className="report-tip" id={id}>
        {text}
      </span>
    </span>
  );
}
