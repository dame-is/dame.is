// <Nesting />: the whole experiment as one React component.
//
// There are two views of the same twenty-eight levels, and a switch between
// them. The diagram is the source drawing in three dimensions (stage.js).
// The zoom is what the diagram is about: one track from the multiverse down
// to the question marks, with a drawing of each level on the way (zoom.js).
// Neither is React. This mounts whichever is showing on one canvas, lays
// the few controls over it, and keeps a list of the levels in the document
// for anyone not looking at the canvas.
//
//   fill       take the whole window, as the site and the standalone build
//              do, instead of sitting in a page at the stylesheet's height
//   onExit     a way back out: a button that calls this. `exitLabel` names
//              where it goes ("Back to <exitLabel>").
//   reactHref  where to say what you made of it, if the host has somewhere
//   view       which view to open on: 'diagram' or 'zoom'
//   take       which way of drawing the diagram (see TAKES in stage.js)

import { useCallback, useEffect, useRef, useState } from 'react';
import { createStage, TAKES } from './stage.js';
import { createZoom } from './zoom.js';
import { LEVELS } from './levels.js';
import { TITLE } from './meta.js';
import './nesting.css';

const VIEWS = [
  ['diagram', 'Diagram'],
  ['zoom', 'Zoom'],
];

export default function Nesting({
  fill = false,
  onExit = null,
  exitLabel,
  reactHref = null,
  view: firstView = 'diagram',
  take = 'lattice',
  className = '',
}) {
  const canvasRef = useRef(null);
  const stageRef = useRef(null);
  const [view, setView] = useState(firstView === 'zoom' ? 'zoom' : 'diagram');
  const [selected, setSelected] = useState(-1);
  // The level in hand goes with you from one view to the other.
  const carried = useRef(-1);
  carried.current = selected;
  const [moved, setMoved] = useState(false);
  const [failed, setFailed] = useState(false);
  const known = TAKES[take] ? take : 'lattice';
  const zooming = view === 'zoom';

  useEffect(() => {
    let stage = null;
    const onSelect = (level) => {
      setSelected(level);
      // The tip on how to zoom has done its work once the camera has moved.
      if (zooming) setMoved(true);
    };
    try {
      const canvas = canvasRef.current;
      if (zooming) {
        stage = createZoom({ canvas, level: carried.current, onSelect });
      } else {
        stage = createStage({ canvas, take: known, onSelect });
        if (carried.current >= 0)
          stage.select(carried.current, { quiet: true });
      }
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
  }, [known, zooming]);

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
      className={`nesting nesting--${zooming ? 'zoom' : known}${
        fill ? ' nesting--fill' : ''
      }${reactHref ? ' nesting--react' : ''}${className ? ` ${className}` : ''}`}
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

      <div className="nesting-top">
        {onExit && (
          <button type="button" className="nesting-link" onClick={onExit}>
            <span aria-hidden="true">←</span> Back to {exitLabel || 'the site'}
          </button>
        )}
        <div className="nesting-views" role="group" aria-label="View">
          {VIEWS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="nesting-link nesting-view"
              aria-pressed={view === key}
              onClick={() => setView(key)}
            >
              {label}
            </button>
          ))}
        </div>
        {reactHref && (
          <a className="nesting-link nesting-react" href={reactHref}>
            Say what you make of it
          </a>
        )}
      </div>

      <div className="nesting-foot">
        <button
          type="button"
          className="nesting-step"
          onClick={() => step(-1)}
          disabled={selected === 0}
          aria-label={zooming ? 'Zoom out a level' : 'The level above'}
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
          {zooming && !moved && (
            <span className="nesting-hint nesting-tip">
              Pinch, scroll or drag up and down to zoom.
            </span>
          )}
        </p>
        <button
          type="button"
          className="nesting-step"
          onClick={() => step(1)}
          disabled={selected === LEVELS.length - 1}
          aria-label={zooming ? 'Zoom in a level' : 'The level below'}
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
