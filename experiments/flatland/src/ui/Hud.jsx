// Everything laid over the game: where you are, what to do, the controls
// under your thumbs, and the sheets that open on top. It reads a snapshot of
// the running game and calls back into it; it holds no game state of its own,
// only which screen and which sheet are showing.
//
// It is laid out as a phone game is. The top holds one button and a marker of
// where you are. Everything you press while playing is along the bottom: a
// stick on the left, the way up and down in the middle, and the extra
// directions on the right. The words sit just above that, by the action. On a
// desk the stick gives way to the keys, drawn as keys that light when held.

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { KEYMAP } from '../flatland.js';
import { KINDS, ORDER } from '../sim/geometry.js';
import { TITLE } from '../meta.js';
import { Rung, Shape } from './shapes.jsx';

const VIEW_NAMES = { above: 'Above', inside: 'Inside', space: 'Space' };
const TOOL_SHEETS = ['add', 'conditions', 'sphere'];

export default function Hud({ game, host, onExit, exitLabel }) {
  const s = useSyncExternalStore(game.subscribe, game.getSnapshot);
  const [screen, setScreen] = useState('title');
  const [sheet, setSheet] = useState(null);
  const topRef = useRef(null);
  const bottomRef = useRef(null);
  const levels = s.mode === 'levels';

  // The game stands still under the title, the menu and the list of levels.
  const held = screen === 'title' || sheet === 'menu' || sheet === 'levels';
  useEffect(() => {
    game.halt(held);
  }, [game, held]);

  // Tell the game how much of itself the interface covers, so it can keep
  // what matters in the part that shows.
  useLayoutEffect(() => {
    const measure = () => {
      const h = host.getBoundingClientRect();
      const t = topRef.current?.getBoundingClientRect();
      const b = bottomRef.current?.getBoundingClientRect();
      game.setInsets({
        top: t ? t.bottom - h.top : 0,
        bottom: b ? h.bottom - b.top : 0,
      });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const watch = new ResizeObserver(measure);
    watch.observe(host);
    if (topRef.current) watch.observe(topRef.current);
    if (bottomRef.current) watch.observe(bottomRef.current);
    return () => watch.disconnect();
  }, [game, host, screen, s.mode, s.view]);

  const close = () => {
    setSheet(null);
    host.focus({ preventScroll: true });
  };

  // A tool's sheet has no business staying open once you are inside a figure
  // or back in the levels.
  const noTools = levels || !!s.out || s.busy;
  useEffect(() => {
    if (noTools) setSheet((open) => (TOOL_SHEETS.includes(open) ? null : open));
  }, [noTools]);

  // Esc backs out of one thing at a time, and from nothing it opens the menu.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || screen === 'title') return;
      if (sheet) {
        setSheet(null);
        host.focus({ preventScroll: true });
      } else if (s.armed) game.arm(null);
      else if (!levels && s.out) game.leave();
      else setSheet('menu');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [game, host, screen, sheet, levels, s.armed, s.out]);

  if (screen === 'title') {
    return (
      <div className="fl-hud">
        <Title
          s={s}
          onPlay={() => {
            game.play();
            setScreen('play');
          }}
          onRoam={() => {
            game.roam();
            setScreen('play');
          }}
          onExit={onExit}
          exitLabel={exitLabel}
        />
      </div>
    );
  }

  const { controls } = s;
  const tray = !levels && !s.out && !s.busy && s.view !== 'inside';
  const stick = s.touch && controls.move !== 'none';
  const axes = s.touch && (controls.vertical || controls.fourth);
  const dock = levels || stick || axes || !!s.out || !s.touch;

  return (
    <div className="fl-hud" data-mode={s.mode}>
      <header className="fl-top" ref={topRef}>
        <button
          type="button"
          className="fl-btn"
          aria-haspopup="dialog"
          onClick={() => setSheet('menu')}
        >
          Menu
        </button>
        {levels ? (
          <Ladder s={s} onOpen={() => setSheet('levels')} />
        ) : (
          <Views s={s} game={game} />
        )}
        <span aria-hidden="true" />
      </header>

      <div className="fl-bottom" ref={bottomRef}>
        <Words s={s} short={!levels} />
        {!levels && tray && s.sel && !s.armed && (
          <Selection sel={s.sel} game={game} />
        )}
        {tray && (
          <div className="fl-tray">
            {TOOL_SHEETS.map((name) => (
              <button
                key={name}
                type="button"
                className="fl-btn"
                aria-haspopup="dialog"
                aria-expanded={sheet === name}
                onClick={() => setSheet(sheet === name ? null : name)}
              >
                {name === 'add'
                  ? 'Add'
                  : name === 'conditions'
                    ? 'Conditions'
                    : 'The Sphere'}
              </button>
            ))}
          </div>
        )}
        {dock && (
          <div className={`fl-dock${axes ? ' fl-dock--axes' : ''}`}>
            <div className="fl-dock-left">
              {stick && <Stick game={game} move={controls.move} />}
              {!s.touch && <Keys controls={controls} />}
            </div>
            <div className="fl-dock-mid">
              {levels && s.ended && (
                <div className="fl-end">
                  <button
                    type="button"
                    className="fl-btn fl-btn--go"
                    onClick={() => game.roam()}
                  >
                    Free roam
                  </button>
                  <button
                    type="button"
                    className="fl-btn"
                    onClick={() => game.startLevel(0)}
                  >
                    Start again
                  </button>
                </div>
              )}
              {levels && <Lift s={s} game={game} />}
              {!levels && s.out && (
                <button
                  type="button"
                  className="fl-btn fl-btn--go"
                  onClick={game.leave}
                >
                  {s.out}
                </button>
              )}
            </div>
            <div className="fl-dock-right">
              {axes && <Axes game={game} controls={controls} />}
            </div>
          </div>
        )}
      </div>

      {sheet === 'menu' && (
        <Sheet title="Menu" onClose={close}>
          <div className="fl-list">
            <button type="button" className="fl-btn fl-btn--go" onClick={close}>
              Resume
            </button>
            {levels ? (
              <>
                <button
                  type="button"
                  className="fl-btn"
                  onClick={() => setSheet('levels')}
                >
                  Levels
                </button>
                <button
                  type="button"
                  className="fl-btn"
                  onClick={() => {
                    game.roam();
                    close();
                  }}
                >
                  Free roam
                </button>
              </>
            ) : (
              <button
                type="button"
                className="fl-btn"
                onClick={() => {
                  game.play();
                  close();
                }}
              >
                Play the levels
              </button>
            )}
            <button
              type="button"
              className="fl-btn"
              aria-pressed={s.captions}
              onClick={() => game.setCaptions(!s.captions)}
            >
              Captions {s.captions ? 'on' : 'off'}
            </button>
            {onExit && (
              <button type="button" className="fl-btn" onClick={onExit}>
                Back to {exitLabel || 'the site'}
              </button>
            )}
          </div>
        </Sheet>
      )}

      {sheet === 'levels' && (
        <Sheet title="Levels" onClose={close}>
          <ol className="fl-levels" reversed>
            {s.levels
              .map((name, i) => ({ name, i }))
              .reverse()
              .map(({ name, i }) => {
                const locked = i > s.reached;
                const here = i === s.level;
                return (
                  <li key={name}>
                    <button
                      type="button"
                      className="fl-btn fl-level"
                      disabled={locked}
                      aria-current={here ? 'step' : undefined}
                      onClick={() => {
                        game.startLevel(i);
                        close();
                      }}
                    >
                      <Rung level={i} />
                      <span className="fl-level-text">
                        <strong>{name}</strong>
                        <span>
                          {locked
                            ? 'Locked'
                            : here
                              ? `${s.identity[i]} You are here.`
                              : s.identity[i]}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
          </ol>
        </Sheet>
      )}

      {sheet === 'add' && (
        <Sheet title="Add" onClose={close} clear>
          <div className="fl-palette">
            {[...ORDER, 'house'].map((kind) => (
              <button
                key={kind}
                type="button"
                className="fl-btn fl-tile"
                onClick={() => {
                  game.arm(kind);
                  close();
                }}
              >
                <Shape kind={kind} />
                <span>{kind === 'house' ? 'House' : KINDS[kind].label}</span>
              </button>
            ))}
          </div>
        </Sheet>
      )}

      {sheet === 'conditions' && (
        <Sheet title="Conditions" onClose={close} clear>
          <label className="fl-field">
            <span>Fog</span>
            <input
              type="range"
              min="0"
              max="100"
              value={s.conditions.fog}
              onChange={(e) => game.setFog(e.target.value)}
            />
            <output>{s.conditions.fogText}</output>
          </label>
          <label className="fl-field">
            <span>Pull of the South</span>
            <input
              type="range"
              min="0"
              max="100"
              value={s.conditions.pull}
              onChange={(e) => game.setPull(e.target.value)}
            />
            <output>{s.conditions.pullText}</output>
          </label>
          <div className="fl-list">
            <button
              type="button"
              className="fl-btn"
              aria-pressed={s.conditions.rain}
              onClick={() => game.setRain(!s.conditions.rain)}
            >
              Rain from the North {s.conditions.rain ? 'on' : 'off'}
            </button>
            <button
              type="button"
              className="fl-btn"
              aria-pressed={s.conditions.paused}
              onClick={game.togglePause}
            >
              {s.conditions.paused
                ? 'Let the town go on'
                : 'Hold the town still'}
            </button>
          </div>
        </Sheet>
      )}

      {sheet === 'sphere' && (
        <Sheet title="The Sphere" onClose={close} clear>
          <div className="fl-list">
            {!s.sphere.fixed && (
              <button
                type="button"
                className="fl-btn"
                onClick={game.sphereToggle}
              >
                {s.sphere.on ? 'Send the Sphere away' : 'Bring the Sphere'}
              </button>
            )}
            <button
              type="button"
              className="fl-btn"
              disabled={!s.sphere.on}
              onClick={game.spherePass}
            >
              Pass through the plane
            </button>
          </div>
          <label className="fl-field">
            <span>Height</span>
            <input
              type="range"
              min="-20"
              max="20"
              step="0.1"
              value={s.sphere.z}
              disabled={!s.sphere.on}
              onChange={(e) => game.setSphereZ(e.target.value)}
            />
            <output>{s.sphere.text}</output>
          </label>
        </Sheet>
      )}
    </div>
  );
}

// The first thing seen: the name, one line, and the two ways in.
function Title({ s, onPlay, onRoam, onExit, exitLabel }) {
  const far = s.reached > 0;
  return (
    <div className="fl-title">
      <h1>{TITLE}</h1>
      <p>
        Start as a point with nowhere to go, and climb one dimension at a time.
        After Edwin Abbott’s book of 1884.
      </p>
      <div className="fl-list">
        <button
          type="button"
          className="fl-btn fl-btn--go"
          autoFocus
          onClick={onPlay}
        >
          {far ? `Continue in ${s.levels[s.level]}` : 'Play'}
        </button>
        <button type="button" className="fl-btn" onClick={onRoam}>
          Free roam
        </button>
        {onExit && (
          <button
            type="button"
            className="fl-btn fl-btn--plain"
            onClick={onExit}
          >
            Back to {exitLabel || 'the site'}
          </button>
        )}
      </div>
    </div>
  );
}

// Where you are on the climb: five marks, the one you are on lit, and its name.
function Ladder({ s, onOpen }) {
  return (
    <button
      type="button"
      className="fl-btn fl-ladder"
      aria-haspopup="dialog"
      aria-label={`${s.levels[s.level]}, level ${s.level + 1} of ${s.levels.length}. Show all levels.`}
      onClick={onOpen}
    >
      <span className="fl-rungs" aria-hidden="true">
        {s.levels.map((name, i) => (
          <Rung
            key={name}
            level={i}
            className={`fl-rung${i === s.level ? ' is-here' : i <= s.reached ? ' is-reached' : ''}`}
          />
        ))}
      </span>
      <span>{s.levels[s.level]}</span>
    </button>
  );
}

// In free roam: the three ways of looking at the town.
function Views({ s, game }) {
  return (
    <div className="fl-views" role="group" aria-label="View">
      {Object.entries(VIEW_NAMES).map(([view, name]) => (
        <button
          key={view}
          type="button"
          className="fl-btn"
          aria-pressed={s.view === view}
          disabled={s.busy}
          onClick={() => game.setView(view)}
        >
          {name}
        </button>
      ))}
    </div>
  );
}

// The words: a world's name as you arrive in it, or a line that passes, and
// under either the one thing to do now. They keep a fixed height so the game
// behind doesn't shift when a line comes or goes.
function Words({ s, short }) {
  return (
    <div className={`fl-words${short ? ' fl-words--short' : ''}`}>
      {s.intro ? (
        <p className="fl-intro" key={s.intro.name} role="status">
          <strong>{s.intro.name}</strong>
          <span>{s.intro.identity}</span>
        </p>
      ) : (
        s.caption && (
          <p
            className={`fl-cap fl-cap--${s.caption.kind}`}
            key={s.caption.text}
            role="status"
          >
            {s.caption.text}
          </p>
        )
      )}
      <p className="fl-goal" aria-live="polite">
        {s.goal}
      </p>
    </div>
  );
}

// The way up and the way down. Both are always there; each is locked until it
// leads somewhere.
function Lift({ s, game }) {
  return (
    <div className="fl-lift">
      <button
        type="button"
        className="fl-btn fl-btn--go"
        disabled={s.rise.locked}
        onClick={game.rise}
      >
        {s.rise.to ? `Rise to ${s.rise.to}` : 'Rise'}
      </button>
      <button
        type="button"
        className="fl-btn"
        disabled={s.down.locked}
        onClick={game.down}
      >
        {s.down.to ? `Down to ${s.down.to}` : 'Down'}
      </button>
    </div>
  );
}

// A stick for a thumb. Where it is pushed is how you move; let go and it
// springs back. In Lineland it only slides one way, since there is only one.
function Stick({ game, move }) {
  const base = useRef(null);
  const knob = useRef(null);
  const held = useRef(null);

  useEffect(() => () => game.setStick(0, 0), [game]);

  const push = (e) => {
    const r = base.current.getBoundingClientRect();
    const reach = Math.max(1, r.width / 2 - 26);
    let dx = e.clientX - (r.left + r.width / 2);
    let dy = move === 'walk' ? 0 : e.clientY - (r.top + r.height / 2);
    const far = Math.hypot(dx, dy);
    if (far > reach) {
      dx *= reach / far;
      dy *= reach / far;
    }
    knob.current.style.transform = `translate(${dx}px, ${dy}px)`;
    const x = dx / reach;
    const y = -dy / reach;
    game.setStick(Math.abs(x) < 0.12 ? 0 : x, Math.abs(y) < 0.12 ? 0 : y);
  };
  const release = () => {
    held.current = null;
    if (knob.current) knob.current.style.transform = '';
    game.setStick(0, 0);
  };

  return (
    <div
      ref={base}
      className={`fl-stick${move === 'walk' ? ' fl-stick--line' : ''}`}
      role="img"
      aria-label={
        move === 'walk'
          ? 'Stick: slide left or right to walk'
          : 'Stick: push to move'
      }
      onPointerDown={(e) => {
        e.preventDefault();
        held.current = e.pointerId;
        base.current.setPointerCapture?.(e.pointerId);
        push(e);
      }}
      onPointerMove={(e) => {
        if (held.current === e.pointerId) push(e);
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span className="fl-knob" ref={knob} />
    </div>
  );
}

// Buttons that act for as long as they are held: up and down in Space, and
// the two ways along the fourth direction beyond it.
function Axes({ game, controls }) {
  return (
    <div className="fl-axes">
      {controls.vertical && (
        <>
          <Hold game={game} name="rise">
            Up
          </Hold>
          <Hold game={game} name="sink">
            Down
          </Hold>
        </>
      )}
      {controls.fourth && (
        <>
          <Hold
            game={game}
            name="ana"
            label="Ana, one way along the fourth direction"
          >
            Ana
          </Hold>
          <Hold
            game={game}
            name="kata"
            label="Kata, the other way along the fourth direction"
          >
            Kata
          </Hold>
        </>
      )}
    </div>
  );
}

function Hold({ game, name, label, children }) {
  useEffect(() => () => game.setKey(name, false), [game, name]);
  const off = () => game.setKey(name, false);
  return (
    <button
      type="button"
      className="fl-btn fl-hold"
      aria-label={label}
      onPointerDown={(e) => {
        e.preventDefault();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        game.setKey(name, true);
      }}
      onPointerUp={off}
      onPointerCancel={off}
      onLostPointerCapture={off}
      onContextMenu={(e) => e.preventDefault()}
    >
      {children}
    </button>
  );
}

function keyGroups({ move, vertical, fourth, look }) {
  const groups = [];
  const arrows = (names) =>
    names.map((n) => [n, { left: '←', right: '→', up: '↑', down: '↓' }[n]]);
  if (move === 'try')
    groups.push({
      caps: arrows(['left', 'up', 'down', 'right']),
      does: 'move',
    });
  if (move === 'walk')
    groups.push({ caps: arrows(['left', 'right']), does: 'walk' });
  if (move === 'turn') {
    groups.push({ caps: arrows(['left', 'right']), does: 'turn' });
    groups.push({ caps: arrows(['up', 'down']), does: 'walk' });
  }
  if (move === 'fly') {
    groups.push({
      caps: [
        ['up', 'W'],
        ['left', 'A'],
        ['down', 'S'],
        ['right', 'D'],
      ],
      does: 'move',
    });
  }
  if (vertical)
    groups.push({
      caps: [
        ['sink', 'Q'],
        ['rise', 'E'],
      ],
      does: 'down, up',
    });
  if (fourth)
    groups.push({
      caps: [
        ['kata', 'F'],
        ['ana', 'R'],
      ],
      does: 'kata, ana',
    });
  if (look) groups.push({ caps: [], does: 'drag to look' });
  return groups;
}

// On a desk: the keys that do something here, drawn as keys. Each lights
// while it is held, so it is plain the game heard it.
function Keys({ controls }) {
  const ref = useRef(null);
  useEffect(() => {
    const light = (e, on) => {
      const name = KEYMAP[e.code];
      if (!name || !ref.current) return;
      for (const cap of ref.current.querySelectorAll(`[data-k="${name}"]`)) {
        cap.classList.toggle('is-down', on);
      }
    };
    const down = (e) => light(e, true);
    const up = (e) => light(e, false);
    const clear = () => {
      for (const cap of ref.current?.querySelectorAll('.is-down') || []) {
        cap.classList.remove('is-down');
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', clear);
    };
  }, []);

  const groups = keyGroups(controls);
  if (!groups.length) return null;
  return (
    <div className="fl-keys" ref={ref}>
      {groups.map((g) => (
        <span className="fl-kg" key={g.does}>
          {g.caps.map(([name, cap]) => (
            <kbd key={name} data-k={name}>
              {cap}
            </kbd>
          ))}
          <span>{g.does}</span>
        </span>
      ))}
    </div>
  );
}

// What is chosen in the town, and what can be done with it.
function Selection({ sel, game }) {
  return (
    <div className="fl-sel">
      <Shape kind={sel.kind} />
      <p className="fl-sel-text">
        <strong>{sel.title}</strong>
        <span>{sel.note}</span>
      </p>
      <div className="fl-sel-actions">
        {sel.canEnter && (
          <button
            type="button"
            className="fl-btn fl-btn--go"
            onClick={game.enter}
          >
            Step inside
          </button>
        )}
        {sel.remove && (
          <button type="button" className="fl-btn" onClick={game.remove}>
            {sel.remove}
          </button>
        )}
      </div>
    </div>
  );
}

// A sheet that comes up from the bottom. `clear` leaves the game showing
// behind it, for the tools you use while looking at the town.
function Sheet({ title, onClose, clear = false, children }) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current
      ?.querySelector(
        '.fl-sheet-body button:not(:disabled), .fl-sheet-body input',
      )
      ?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      className={`fl-scrim${clear ? ' fl-scrim--clear' : ''}`}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="fl-sheet"
        role="dialog"
        aria-modal={clear ? undefined : 'true'}
        aria-label={title}
        ref={ref}
      >
        <header className="fl-sheet-head">
          <h2>{title}</h2>
          <button type="button" className="fl-btn" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="fl-sheet-body">{children}</div>
      </section>
    </div>
  );
}
