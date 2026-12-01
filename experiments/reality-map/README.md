# Reality map

A diagram of what is inside what, from the multiverse down to strings and
three question marks, in two views. **Diagram** is the drawing itself, lifted
off the page so it can be turned around. **Travel** is what the drawing is
about: one track through all twenty-eight levels, with the camera riding it
from a foam of universes down into a person, a cell, an atom and whatever
strings are made of. It opens on Travel.

```
npm run dev      # http://localhost:5183
npm test         # the lattice and the scenes
npm run build    # a standalone build in dist/
```

(From the repo root: `npm run dev -w @dame-is/reality-map`, and so on.)

## The diagram

The source is a small image: three triangles of circles, one above the other,
with a name beside each row. The first runs from Multiverse (one circle) down
to Country (ten). One circle of the Country row is the tip of the second
triangle, which runs from State or Province (two) to Cell (ten), and one Cell
is the tip of the third: Organelle down to Quarks & Gluons, then "Strings (?)"
and three rows named only "(?)". Each circle is joined to the two below it.

The names and their order are the diagram's, kept as they are
([`src/levels.js`](src/levels.js)). Who drew it, and where it first
appeared, isn't known. It was found on
[Are.na](https://are.na/block/17869064), which had it from an image hosted on
Twitter. A copy is kept here at its own size, 295×552
([`src/original.jpg`](src/original.jpg)), and "Info", beside the views,
shows it with a link to that block (`src/Source.jsx`).

## The diagram view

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

Using it:

- Drag sideways to turn it. Let go and it coasts back to a slow turn of its
  own.
- Drag up or down to tilt it, and see the rows from above or below.
- It opens with Planet picked, as Travel opens at Planet. Tap a name, or
  slide a finger down the names, to pick another. Its row fills in and its
  name is shown large at the foot. The two arrow buttons step up and down a
  level. Until it is touched, a tip on how to use it sits under the name.
- Keys: up and down step through the levels, left and right turn it, Escape
  lets go of the level.

With `prefers-reduced-motion` it doesn't turn by itself. Nothing is drawn
while the tab is hidden. The levels are also in the document as an ordered
list, for a screen reader.

## The travel view

Each level is a line drawing of one thing, made to fit a ball of radius 1
([`src/scenes.js`](src/scenes.js)). A drawing has an outline, which is how
the thing looks from outside, and an inside, which shows once it is close.
The inside is mostly the thing's parts, each one drawn as the outline of the
level below. One of those parts is where the track goes next. So a galaxy
is a disc with two arms; closer, it is stars; one star is a ring that turns
out to be the outermost orbit of a star system; one of its planets is a globe
with land on it; and so on down.

The camera ([`src/zoom.js`](src/zoom.js)) does one thing: it heads for that
part until it fills the view, or backs out again. Where it is on the track is
one number, 0 at the multiverse and 27 at the last question mark. It opens at
Planet, which everyone knows, with somewhere to go both ways.

- Drag or scroll down to go down a level and up to go up one, the same way
  the two arrow buttons point. Pinch works too: spread to go in. Let go and
  it settles on the nearest level.
- Drag sideways to turn the view.
- The marks down the right-hand edge are the track. Touch one to ride there,
  or slide along them. The two arrow buttons go a level at a time.
- Keys: up and down a level at a time, Home and End to either end, left and
  right to turn.

Some things move by themselves: the galaxy and the planet turn, the planets
go round their star (the near ones quickest), and the string vibrates. With
`prefers-reduced-motion` nothing moves by itself and a change of level is a
cut, not a ride.

Switching views keeps the level: pick Galaxy on the diagram, switch, and
Travel opens at the galaxy. Nothing is kept between visits: a page loaded
afresh starts at Planet.

## What a level is

In either view, the name of the level in hand is shown large at the foot, and
it is a button. It opens a sheet with the opening of that level's Wikipedia
article and a link to the rest ([`src/Info.jsx`](src/Info.jsx)). The three
"(?)" levels have no article, and the sheet says so.

The excerpts are kept in the repo ([`src/articles.js`](src/articles.js)),
not fetched by the page, so opening the sheet costs a visitor nothing and
sends Wikipedia nothing about them. [`scripts/wikipedia.mjs`](scripts/wikipedia.mjs)
writes that file from Wikipedia's summary API, with whole sentences up to
about 380 characters each, and records the revision each came from:

```
npm run excerpts      # fetch them again; they were last fetched 2026-11-29
```

Most levels use the article of the same name. Where the diagram's word and
Wikipedia's differ, the script says which article was chosen and why: the
diagram's "Star system", a star and what goes round it, is Wikipedia's
"Planetary system", for one.

The excerpts are Wikipedia's text, used under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/), and the
sheet credits them. That licence, not this repo's, covers `src/articles.js`.

### What it draws, and what it makes up

The diagram names kinds of thing, not particular ones, and Travel has to
draw one of each. Where that meant choosing, this is what was chosen:

| level                           | drawn as                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------- |
| Multiverse                      | A foam of bubbles, each a universe. It has no outline: nothing is known to be outside it.         |
| Universe                        | A web of threads, with matter gathered where they meet.                                           |
| Supercluster complex to cluster | Loose gatherings, with no edge to draw: a wall, a clump, then galaxies each lying its own way.    |
| Galaxy, Star system, Planet     | A two-armed spiral; a star with eight orbits; a globe with seven patches of land.                 |
| Continent, Country, State       | One invented map, cut finer each time. Nowhere real.                                              |
| City, Local community, Family   | A street grid, a few streets of houses, and one house with four people in front of it.            |
| Person                          | An artist's mannequin, with vessels through it.                                                   |
| Organ system, Organ             | The airways, and a lung, sliced into the sheets of tissue it is built from.                       |
| Tissue, Cell, Organelle         | A sheet of packed cells; a cell with a nucleus; a mitochondrion with its folded inner membrane.   |
| Molecule                        | A ring of six atoms with arms: the shape of a small sugar, not any one molecule.                  |
| Atom                            | A cloud of electrons in two shells round a nucleus.                                               |
| Hadrons & Electrons             | One proton or neutron: three quarks, and coils for what holds them.                               |
| Quarks & Gluons, Strings (?)    | A quark as a ring with one closed loop in it, vibrating. Strings are a hypothesis, not a finding. |
| (?) three times                 | Rings with question marks in them, fewer each time, and at the bottom just one.                   |

None of it is to scale. Every step down is drawn as about the same amount of
zoom, where the real steps run from a factor of a few (a state in its
country) to tens of millions (a star system in its galaxy). An atom's nucleus
is tens of thousands of times narrower than the atom, and is drawn here at a
twentieth of it. The track also follows
one thing at each level and leaves the rest behind, as the diagram does when
it grows a new triangle from a single circle.

## Three takes on the diagram

How the diagram view is drawn is still open, so there are three ways of
drawing it, chosen with `?take=` in the address:

| `?take=`                | what it is                                                                                                                                                                                                  |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lattice` (the default) | The above: rings and struts on paper, the whole column in view.                                                                                                                                             |
| `packed`                | The same tetrahedra as touching balls, a colour to each.                                                                                                                                                    |
| `descent`               | Each tetrahedron a tenth the size of the last, hanging under one node of it, faces only. The view frames one level at a time and dives through the node into the next. Drag up and down, or use the arrows. |

`packed` and `descent` are rough. Once one is chosen the others come out,
along with the `take` prop and the reading of `?take=` in
[`standalone/main.jsx`](standalone/main.jsx) and the site's
`src/pages/RealityMap.jsx`.

## As a component

```jsx
import RealityMap from '@dame-is/reality-map';

<RealityMap fill onExit={leave} exitLabel="dame.is" />;
```

`fill` takes the whole window. `onExit` and `exitLabel` give it a "Back to …"
button. It opens on Travel; `view="diagram"` opens on Diagram instead
(`?view=diagram` in the address does the same in the standalone build and on
the site). It brings its own stylesheet and reads none of the host's, and
depends on nothing but React.

## What hasn't been checked

Both views and the info sheet have been looked at in headless Chromium at
390×664 and 1440×900, alone and inside the site, and driven there with
synthetic touches (tap, drag, pinch). Neither has been tried on a real phone, so how a drag or a
pinch feels under a thumb and how fast it draws there are unknown. A phone
turned on its side gets the diagram's whole column squeezed into the short
side, with the names too small to read; that layout hasn't been designed yet.

The science in Travel is from memory, not checked against sources. The
order of the levels is the diagram's and the drawings are schematic, but the
two ratios quoted above (galaxy to star system, atom to nucleus) are
round figures that should be checked before anyone leans on them.
