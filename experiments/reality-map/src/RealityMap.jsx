// <RealityMap />: the whole experiment as one React component.
//
// There are two views of the same twenty-eight levels, and a switch between
// them. The diagram is the source drawing in three dimensions (stage.js).
// The zoom is what the diagram is about: one track from the multiverse down
// to the question marks, with a drawing of each level on the way (zoom.js).
// Neither is React. This mounts whichever is showing on one canvas, lays
// the few controls over it, and keeps a list of the levels in the document
// for anyone not looking at the canvas. The name of the level in hand, at
// the foot, opens a sheet saying what that level is (Info.jsx), and the
// button beside the views one showing the diagram it is drawn from
// (Source.jsx).
//
//   fill       take the whole window, as the site and the standalone build
//              do, instead of sitting in a page at the stylesheet's height
//   onExit     a way back out: a button that calls this. `exitLabel` names
//              where it goes ("Back to <exitLabel>").
//   view       which view to open on: 'diagram' or 'zoom'
//   take       which way of drawing the diagram (see TAKES in stage.js)

import { useCallback, useEffect, useRef, useState } from 'react';
import { createStage, TAKES } from './stage.js';
import { createZoom } from './zoom.js';
import Info from './Info.jsx';
import Source from './Source.jsx';
import { LEVELS } from './levels.js';
import { TITLE } from './meta.js';
import './reality-map.css';

const VIEWS = [
  ['diagram', 'Diagram'],
  ['zoom', 'Zoom'],
];

export default function RealityMap({
  fill = false,
  onExit = null,
  exitLabel,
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
  // Which level the info sheet is open on, or -1 for shut.
  const [about, setAbout] = useState(-1);
  const [source, setSource] = useState(false);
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
      // The sheet has the keyboard while it is open. A focused button or
      // link doesn't use these keys, so they still work from one.
      if (event.target.closest('dialog')) return;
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
      className={`reality-map reality-map--${zooming ? 'zoom' : known}${
        fill ? ' reality-map--fill' : ''
      }${className ? ` ${className}` : ''}`}
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-label={TITLE}
      role="group"
    >
      <canvas
        ref={canvasRef}
        className="reality-map-canvas"
        aria-hidden="true"
      />

      {/* What the canvas shows, for a reader who can't see it. */}
      <ol className="reality-map-list">
        {LEVELS.map((l, i) => (
          <li key={`${i}-${l.name}`}>{l.name}</li>
        ))}
      </ol>

      <div className="reality-map-top">
        {onExit && (
          <button type="button" className="reality-map-link" onClick={onExit}>
            <span aria-hidden="true">←</span> Back to {exitLabel || 'the site'}
          </button>
        )}
        <button
          type="button"
          className="reality-map-link reality-map-source"
          aria-label="The original diagram"
          aria-haspopup="dialog"
          onClick={() => setSource(true)}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
            <circle cx="12" cy="12" r="9.5" />
            <path d="M12 10.5v6.5" />
            <circle cx="12" cy="7.25" r="0.6" />
          </svg>
        </button>
        <div className="reality-map-views" role="group" aria-label="View">
          {VIEWS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              className="reality-map-link reality-map-view"
              aria-pressed={view === key}
              onClick={() => setView(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="reality-map-foot">
        <button
          type="button"
          className="reality-map-step"
          onClick={() => step(-1)}
          disabled={selected === 0}
          aria-label={zooming ? 'Zoom out a level' : 'The level above'}
        >
          <span aria-hidden="true">↑</span>
        </button>
        <p className="reality-map-readout" aria-live="polite">
          {level ? (
            <button
              type="button"
              className="reality-map-name"
              aria-haspopup="dialog"
              onClick={() => setAbout(selected)}
            >
              {level.name}
            </button>
          ) : (
            <span className="reality-map-hint">
              Drag to turn it. Pick a level by its name.
            </span>
          )}
          {zooming && !moved && (
            <span className="reality-map-hint reality-map-tip">
              Pinch, scroll or drag up and down to zoom.
            </span>
          )}
        </p>
        <button
          type="button"
          className="reality-map-step"
          onClick={() => step(1)}
          disabled={selected === LEVELS.length - 1}
          aria-label={zooming ? 'Zoom in a level' : 'The level below'}
        >
          <span aria-hidden="true">↓</span>
        </button>
      </div>

      <Info level={about} onClose={() => setAbout(-1)} />
      <Source open={source} onClose={() => setSource(false)} />

      {failed && (
        <p className="reality-map-failed">
          This is drawn on a canvas, and this browser wouldn’t give it one.
        </p>
      )}
    </div>
  );
}
