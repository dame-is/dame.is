# Nesting

A diagram of what is inside what, from the multiverse down to strings and
three question marks, lifted off the page so it can be turned around.

```
npm run dev      # http://localhost:5183
npm test         # the lattice
npm run build    # a standalone build in dist/
```

(From the repo root: `npm run dev -w @dame-is/nesting`, and so on.)

## The diagram

The source is a small image: three triangles of circles, one above the other,
with a name beside each row. The first runs from Multiverse (one circle) down
to Country (ten). One circle of the Country row is the tip of the second
triangle, which runs from State or Province (two) to Cell (ten), and one Cell
is the tip of the third: Organelle down to Quarks & Gluons, then "Strings (?)"
and three rows named only "(?)". Each circle is joined to the two below it.

The names and their order are the diagram's, kept as they are
([`src/levels.js`](src/levels.js)). Who drew it isn't recorded here yet.

## In three dimensions

On paper a circle stands on two. Off the paper it can stand on three, and
each triangle becomes a tetrahedron: row k is itself a triangle with k circles
a side, so the rows go 1, 3, 6, 10 and on to 55, where the diagram's go 1, 2,
3 and on to 10. A tetrahedron of ten rows has a node dead centre in its bottom
row, and the next one grows from that node, so the three hang on one axis.
[`src/lattice.js`](src/lattice.js) builds this, and its tests hold it to the
counts and to every strut being the same length.

It is drawn on a 2D canvas ([`src/stage.js`](src/stage.js)): each node a
ring, each strut a line, painted back to front with the far side lighter.
There is no 3D engine. The camera turns about the vertical, with a little
perspective across and none down, so a row stays a level row however tall the
column is and the names sit beside their rows as they do on the diagram.

## Using it

- Drag sideways to turn it. Let go and it coasts back to a slow turn of its
  own.
- Drag up or down to tilt it, and see the rows from above or below.
- Tap a name, or slide a finger down the names, to pick a level. Its row fills
  in and its name is shown large at the foot. The two arrow buttons step up
  and down a level.
- Keys: up and down step through the levels, left and right turn it, Escape
  lets go of the level.

With `prefers-reduced-motion` it doesn't turn by itself. Nothing is drawn
while the tab is hidden. The levels are also in the document as an ordered
list, for a screen reader.

## Three takes

The direction is still open, so there are three ways of drawing it, chosen
with `?take=` in the address:

| `?take=`                | what it is                                                                                                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lattice` (the default) | The above: rings and struts on paper, the whole column in view.                                                                                                                                             |
| `packed`                | The same tetrahedra as touching balls, a colour to each.                                                                                                                                                    |
| `descent`               | Each tetrahedron a tenth the size of the last, hanging under one node of it, faces only. The view frames one level at a time and dives through the node into the next. Drag up and down, or use the arrows. |

`packed` and `descent` are rough. Once one is chosen the others come out,
along with the `take` prop and the reading of `?take=` in
[`standalone/main.jsx`](standalone/main.jsx) and the site's
`src/pages/Nesting.jsx`.

## As a component

```jsx
import Nesting from '@dame-is/nesting';

<Nesting
  fill
  onExit={leave}
  exitLabel="dame.is"
  reactHref="/somewhere#react"
/>;
```

`fill` takes the whole window. `onExit` and `exitLabel` give it a "Back to …"
button, and `reactHref` a "Say what you make of it" link. It brings its own
stylesheet and reads none of the host's, and depends on nothing but React.

## What hasn't been checked

It has been looked at in headless Chromium at 390×700 and 1440×900, alone and
inside the site. It has not been tried on a real phone, so how a drag feels
under a thumb and how fast it draws there are unknown. A phone turned on its
side gets the whole column squeezed into the short side, with the names too
small to read; that layout hasn't been designed yet.
