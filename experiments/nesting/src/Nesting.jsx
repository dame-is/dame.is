// <Nesting />: the whole experiment as one React component.
//
// The drawing is not React (src/stage.js owns the canvas, the clock and the
// pointer). This mounts it, lays the few controls over it, and keeps a list
// of the levels in the document for anyone not looking at the canvas.
//
//   fill       take the whole window, as the site and the standalone build
//              do, instead of sitting in a page at the stylesheet's height
//   onExit     a way back out: a button that calls this. `exitLabel` names
//              where it goes ("Back to <exitLabel>").
//   reactHref  where to say what you made of it, if the host has somewhere
//   take       which way of drawing it (see TAKES in stage.js)

import { useCallback, useEffect, useRef, useState } from 'react';
import { createStage, TAKES } from './stage.js';
import { LEVELS } from './levels.js';
import { TITLE } from './meta.js';
import './nesting.css';

export default function Nesting({
  fill = false,
  onExit = null,
  exitLabel,
  reactHref = null,
  take = 'lattice',
  className = '',
}) {
  const canvasRef = useRef(null);
  const stageRef = useRef(null);
  const [selected, setSelected] = useState(-1);
  const [failed, setFailed] = useState(false);
  const known = TAKES[take] ? take : 'lattice';

  useEffect(() => {
    let stage = null;
    try {
      stage = createStage({
        canvas: canvasRef.current,
        take: known,
        onSelect: setSelected,
      });
      stageRef.current = stage;
      setSelected(stage.selected);
      setFailed(false);
    } catch (error) {
      console.error(error);
      setFailed(true);
    }
    return () => {
      stage?.destroy();
      stageRef.current = null;
    };
  }, [known]);

  const step = useCallback((by) => stageRef.current?.step(by), []);

  const onKeyDown = useCallback(
    (event) => {
      if (event.target.closest('a, button')) return;
      const stage = stageRef.current;
      if (!stage) return;
      const keys = {
        ArrowDown: () => step(1),
        ArrowUp: () => step(-1),
        ArrowLeft: () => stage.turn(-0.2),
        ArrowRight: () => stage.turn(0.2),
        Home: () => stage.select(0),
        End: () => stage.select(LEVELS.length - 1),
        Escape: () => stage.select(-1),
      };
      const act = keys[event.key];
      if (!act) return;
      event.preventDefault();
      act();
    },
    [step],
  );

  const level = selected >= 0 ? LEVELS[selected] : null;

  return (
    <div
      className={`nesting nesting--${known}${fill ? ' nesting--fill' : ''}${
        className ? ` ${className}` : ''
      }`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={TITLE}
      role="group"
    >
      <canvas ref={canvasRef} className="nesting-canvas" aria-hidden="true" />

      {/* What the canvas shows, for a reader who can't see it. */}
      <ol className="nesting-list">
        {LEVELS.map((l, i) => (
          <li key={`${i}-${l.name}`}>{l.name}</li>
        ))}
      </ol>

      {(onExit || reactHref) && (
        <div className="nesting-top">
          {onExit && (
            <button type="button" className="nesting-link" onClick={onExit}>
              <span aria-hidden="true">←</span> Back to{' '}
              {exitLabel || 'the site'}
            </button>
          )}
          {reactHref && (
            <a className="nesting-link nesting-react" href={reactHref}>
              Say what you make of it
            </a>
          )}
        </div>
      )}

      <div className="nesting-foot">
        <button
          type="button"
          className="nesting-step"
          onClick={() => step(-1)}
          disabled={selected === 0}
          aria-label="The level above"
        >
          <span aria-hidden="true">↑</span>
        </button>
        <p className="nesting-readout" aria-live="polite">
          {level ? (
            <span className="nesting-name">{level.name}</span>
          ) : (
            <span className="nesting-hint">
              Drag to turn it. Pick a level by its name.
            </span>
          )}
        </p>
        <button
          type="button"
          className="nesting-step"
          onClick={() => step(1)}
          disabled={selected === LEVELS.length - 1}
          aria-label="The level below"
        >
          <span aria-hidden="true">↓</span>
        </button>
      </div>

      {failed && (
        <p className="nesting-failed">
          This is drawn on a canvas, and this browser wouldn’t give it one.
        </p>
      )}
    </div>
  );
}
