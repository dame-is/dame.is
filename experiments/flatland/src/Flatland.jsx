// <Flatland />: the whole game as one React component.
//
// It is the only thing a host page has to render. The game itself is not
// React (src/flatland.js owns the canvas, the clock and the pointer); this
// mounts it into a div, lays the interface over it, and takes it down again.
//
//   fill      take the whole window, as the standalone build does, instead
//             of sitting in a page at the height the stylesheet gives it
//   storage   where progress is kept: { load, save }. Leave it out for
//             localStorage; pass null to keep nothing. Keep the same object
//             between renders, or the game restarts.
//   onReady   called with the running game (src/flatland.js's API) once it is
//             up: for a host that wants to drive it, or for the console.
//   onExit    give the game a way back out: a button that calls this. For a
//             host that has handed it the whole window (`fill`) and has
//             somewhere to return to. `exitLabel` names that somewhere
//             ("Back to <exitLabel>").

import { useEffect, useRef, useState } from 'react';
import { createFlatland } from './flatland.js';
import Hud from './ui/Hud.jsx';
import { TITLE } from './meta.js';
import './flatland.css';

export default function Flatland({
  fill = false,
  storage,
  className = '',
  onReady,
  onExit,
  exitLabel,
}) {
  const hostRef = useRef(null);
  const [game, setGame] = useState(null);
  const ready = useRef(onReady);
  ready.current = onReady;

  useEffect(() => {
    const made = createFlatland({
      host: hostRef.current,
      ...(storage !== undefined ? { storage } : {}),
    });
    setGame(made);
    ready.current?.(made);
    return () => {
      made.destroy();
      setGame(null);
    };
  }, [storage]);

  return (
    <div
      ref={hostRef}
      className={`flatland${fill ? ' flatland--fill' : ''}${className ? ` ${className}` : ''}`}
      tabIndex={0}
      role="application"
      aria-label={TITLE}
    >
      {game && (
        <Hud
          game={game}
          host={hostRef.current}
          onExit={onExit}
          exitLabel={exitLabel}
        />
      )}
    </div>
  );
}
