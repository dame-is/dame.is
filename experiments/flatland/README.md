# Flatland

A small game after Edwin Abbott's _Flatland: A Romance of Many Dimensions_
(1884). You start as a point with nowhere to go, and become a line, a square,
a cube and something past a cube, one dimension at a time. There is also a
small town of Flatland to roam as you like.

```
npm run dev      # http://localhost:5183
npm test         # the rules of the game
npm run build    # a standalone build in dist/
```

(From the repo root: `npm run dev -w @dame-is/flatland`, and so on.)

## How it plays

There are two ways in, and the title offers both.

### The levels

Five worlds, one dimension apart. Each ends at something that cannot be passed
from inside it, and the next dimension up is the way past. What you are is the
book's own series: "Points, Lines, Squares, Cubes, Extra-Cubes".

| world       | you are       | you see               | what stops you                      |
| ----------- | ------------- | --------------------- | ----------------------------------- |
| Pointland   | a Point       | yourself              | there is no direction to move in    |
| Lineland    | a Line        | two points            | a neighbour on each side, for good  |
| Flatland    | a Square      | one line              | a house with five walls and no door |
| Spaceland   | a Cube        | the plane, from above | a closed box hanging in Space       |
| Thoughtland | an Extra-Cube | Space, from outside   | nothing: the book stops at four     |

The screen gains a dimension as you do. The point stretches into your line;
your line runs out to the edges and becomes your line of sight; that line is
the plane seen edge-on, and it opens out under you as you are lifted.

- **The way up and the way down** are always on screen. The way up is locked
  until you have found the thing that blocks you; the way down plays the way
  up backwards.
- **Flatland is seen as a Flatlander sees it**: one line, brighter where
  things are near and dimmer where the fog takes them. A label over the line
  says which way the voice you are following is.
- **In Spaceland you are a Cube**, and to get into the closed house you lower
  yourself into the plane, where the slice of you that it can hold is a
  Square again.
- **Thoughtland is a picture by analogy**, not a simulation of four
  dimensions. Moving along the fourth direction turns your second cube
  through your first, fades the sides of the box, and draws Space back.
- **A hint** comes up if you have been stuck in one place for a while.

Progress is kept in the browser (`localStorage`, under `flatland`).

### Free roam

One town of about twenty figures and six houses, and three ways of looking at
it:

- **Above**: the plane as the book's figures draw it. Drag figures and houses,
  turn a figure by its handle, add more, and change the fog, the pull of the
  South and the rain. A strip across the top shows what the chosen figure
  sees.
- **Inside**: step into a figure and its line of sight is the whole screen.
  Rising out opens the line back into the plane.
- **Space**: the plane as a sheet, with you as the Sphere. Lower yourself
  through it and Flatland sees a circle that swells and shrinks.

### What is from the book, and what isn't

Checked against the Project Gutenberg text (ebook #201) on 2026-11-15:
figures are about eleven inches across and the Sphere thirteen; houses are
five-sided with the roof to the north, where the rain comes from, and a door
on the east and the west; there is a pull to the South; houses look dimmer
than figures; a Line seen end-on is all but invisible; and with no fog, every
line looks equally clear. The quoted lines in the game are exact.

Changed on purpose: the book ranks its figures by class and makes its women
Lines. Here figures are named for their shapes and nothing else, the doors are
"wide" and "narrow", and the pull of the South is the same for everyone.

Guessed: where a figure's eye sits (on its front corner), how wide its view is
(120°), how quickly fog dims things, and how big a house is. The two names for
the directions along a fourth dimension, _ana_ and _kata_, are Charles Howard
Hinton's, not Abbott's.

## How it is built

```
src/
  index.js          the front door: what a host may import
  meta.js           its title and pitch, importable without loading the rest
  Flatland.jsx      the React component: mounts the game, lays the HUD over it
  flatland.js       the game: the canvas, the clock, the pointer and the keys
  flatland.css      the frame and the interface, scoped under .flatland
  sim/              the rules, as plain functions with tests
    geometry.js       the measurements, the figures' outlines, houses, walls
    sight.js          what a Flatlander sees: rays cast across the plane
    levels.js         the climb: what is said and asked, Lineland, the box
  view/
    projection.js     a camera over the plane, and points of space on screen
  ui/
    Hud.jsx           everything laid over the game
    shapes.jsx        the small drawings the buttons use
```

The game is not React. `createFlatland({ host, storage })` puts a canvas in
`host`, runs its own loop, and returns an object with `subscribe` and
`getSnapshot` for an interface to draw from and methods for everything a
player can do. `Hud.jsx` reads that snapshot with `useSyncExternalStore` and
holds no game state of its own, only which screen and which sheet are open.

The HUD tells the game how much of the top and bottom it covers
(`setInsets`), and the game keeps the line of sight, the map and the camera's
middle in the part that shows.

The canvas reads its colours from the `--fl-*` properties on `.flatland`, so
they are set once, in the stylesheet.

## Embedding it

```jsx
import Flatland, { TITLE, PITCH } from '@dame-is/flatland';

<Flatland fill onExit={() => history.back()} exitLabel="the site" />;
```

- `fill` takes the whole window. Without it the game sits in the page at
  `--flatland-height` (by default, most of the screen's height).
- `onExit` and `exitLabel` give it a way back out, shown on the title and in
  the menu.
- `storage` is where progress is kept: `{ load, save }`. Leave it out for
  `localStorage`; pass `null` to keep nothing.
- `onReady` is called with the running game.
- `--flatland-font` sets its typeface. It uses one, a serif from the system.

It brings its own stylesheet and reads nothing from the page around it.

## On a phone

It is laid out as a phone game is. The top has one button and a marker of
where you are. Everything pressed while playing is along the bottom: a stick
under the left thumb, the way up and down in the middle, and the buttons for
up, down and the fourth direction under the right. The words sit just above
that, by the action. Menus and tools come up as sheets.

On a desk the stick gives way to the keys, drawn as keys that light while
held: arrows or W A S D to move, Q and E for down and up, F and R along the
fourth direction, Esc for the menu.

## What might come next

- `flatland.js` is one long file. Its drawing (the map, the line of sight,
  the view from Space, the levels) should move into `view/`, the way the
  rules already live in `sim/`.
- Sound: there is none. A Line's "peace-cry" and the voice you follow in
  Flatland are both things the book has you hear.
- Recognising figures by sight, which the book spends a chapter on: telling a
  Triangle from a Pentagon by how quickly its line fades.
- The words are stand-ins. Every caption, goal and label is waiting to be
  rewritten.
