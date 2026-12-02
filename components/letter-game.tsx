'use client';

import * as React from 'react';
import { usePathname } from 'next/navigation';
import { createGame, type Game, type Hud } from '@/lib/letter-game/engine';

const COLUMN = '[data-letter-game]';

function Key({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded border border-border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">{children}</kbd>;
}

// Arrow keys in MacBook proportions, the starting key emphasised
function ArrowKeys() {
  return (
    <svg aria-hidden viewBox="0 0 26 12" className="h-3 w-[26px]" fill="currentColor">
      <rect x="9" width="8" height="5.5" rx="1.25" opacity={0.3} />
      <rect y="6.5" width="8" height="5.5" rx="1.25" opacity={0.3} />
      <rect x="9" y="6.5" width="8" height="5.5" rx="1.25" />
      <rect x="18" y="6.5" width="8" height="5.5" rx="1.25" opacity={0.3} />
    </svg>
  );
}

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <span>
      <span className="text-foreground">{value}</span> {label}
    </span>
  );
}

export function LetterGame() {
  const pathname = usePathname();
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const gameRef = React.useRef<Game | null>(null);
  const [round, setRound] = React.useState(0);
  const [hud, setHud] = React.useState<Hud | null>(null);
  const playing = round > 0;
  const hudRef = React.useRef(hud);
  hudRef.current = hud;

  const start = React.useCallback(() => setRound((r) => r + 1), []);
  const quit = React.useCallback(() => {
    setRound(0);
    setHud(null);
  }, []);

  // Eases the letters home first; quitting then hands over to the real text a frame later
  const reset = React.useCallback(
    (next: 'quit' | 'restart') => {
      const game = gameRef.current;
      if (!game) return next === 'quit' ? quit() : start();
      game.rewind(() => {
        if (next === 'restart') return start();
        const column = document.querySelector<HTMLElement>(COLUMN);
        if (column) column.dataset.letterGame = '';
        requestAnimationFrame(quit);
      });
    },
    [quit, start]
  );

  React.useEffect(() => {
    const canvas = canvasRef.current;
    const column = document.querySelector<HTMLElement>(COLUMN);
    if (!round || !canvas || !column) return;

    const html = document.documentElement;
    const overflow = html.style.overflow;
    html.style.overflow = 'hidden';
    const game = createGame(canvas, column, setHud);
    column.dataset.letterGame = 'on';
    gameRef.current = game;

    return () => {
      game.destroy();
      gameRef.current = null;
      column.dataset.letterGame = '';
      html.style.overflow = overflow;
    };
  }, [round]);

  // Positions are measured once, so any resize or navigation ends the game
  React.useEffect(() => {
    if (!playing) return;
    window.addEventListener('resize', quit);
    return () => window.removeEventListener('resize', quit);
  }, [playing, quit]);
  React.useEffect(quit, [pathname, quit]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target;
      if (target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      const phase = hudRef.current?.phase;
      if (phase === 'rewind') return;

      if (e.key === 'ArrowDown' && (!playing || phase === 'over' || phase === 'won')) {
        e.preventDefault();
        if (playing) reset('restart');
        else start();
      } else if (playing && e.key === 'Escape') {
        e.preventDefault();
        reset('quit');
      } else if (playing && (e.key === 'p' || e.key === 'P')) {
        gameRef.current?.togglePause();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playing, start, reset]);

  const ended = hud?.phase === 'over' || hud?.phase === 'won';
  const rewinding = hud?.phase === 'rewind';

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden
        className={playing ? 'fixed inset-0 z-40 h-dvh w-screen touch-none print:hidden' : 'hidden'}
      />

      {!playing && (
        <button
          type="button"
          onClick={start}
          className="fixed top-2 right-4 z-40 flex h-6 items-center gap-1.5 text-xs text-muted-foreground/70 transition-colors hover:text-foreground print:hidden"
          aria-label="Play a game with this page's letters (down arrow)"
        >
          Play
          <ArrowKeys />
        </button>
      )}

      {playing && hud && !rewinding && (
        <>
          <div className="pointer-events-none fixed top-2 left-4 z-50 flex h-6 items-center gap-2 font-mono text-[11px] text-muted-foreground tabular-nums">
            <Stat value={hud.score} label="pts" />
            <span>·</span>
            <Stat value={hud.balls} label={hud.balls === 1 ? 'ball' : 'balls'} />
            <span>·</span>
            <Stat value={hud.left} label="left" />
            {hud.fast && <span>· fast</span>}
            {hud.paused && <span>· paused</span>}
          </div>
          <div className="fixed top-2 right-4 z-50 flex h-6 items-center gap-2">
            <button type="button" onClick={() => reset('quit')} aria-label="Quit the game">
              <Key>esc</Key>
            </button>
            <button type="button" onClick={() => gameRef.current?.togglePause()} aria-label="Pause the game">
              <Key>P</Key>
            </button>
          </div>
        </>
      )}

      {playing && hud && ended && (
        <div role="status" className="fixed inset-0 z-50 flex items-center justify-center bg-background/70">
          <div className="space-y-3 text-center">
            <p className="text-base font-medium text-foreground">{hud.phase === 'won' ? 'All clear' : 'Game over'}</p>
            <p className="font-mono text-xs text-muted-foreground tabular-nums">
              {hud.score} pts · {hud.total - hud.left}/{hud.total} letters
            </p>
            <div className="flex items-center justify-center gap-4 text-sm text-muted-foreground">
              <button type="button" onClick={() => reset('restart')} className="flex items-center gap-1.5 hover:text-foreground">
                <Key>↓</Key> play again
              </button>
              <button type="button" onClick={() => reset('quit')} className="flex items-center gap-1.5 hover:text-foreground">
                <Key>esc</Key> quit
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
