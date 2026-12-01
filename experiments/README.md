# Experiments

Each folder here is one experiment from [`/experimenting`](../README.md#experimenting),
kept as a small project of its own: its own `package.json`, its own
dependencies, its own README, its own tests, and its own standalone build. The
site embeds an experiment by importing it like any other package. Nothing an
experiment needs lives under the site's `src/`, and nothing in the site reaches
into an experiment past its front door.

The point is that an experiment can leave. If one turns out to be good enough
to be a project, its folder is already the project: copy it out, `npm install`,
and it runs.

This file is how the folder works. What an experiment should be like to open
and use (full screen, phones first) is in [`CLAUDE.md`](CLAUDE.md), written
for the agents that build them.

| folder                                             | what it is                                                                        | its demo on the site                        |
| -------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------- |
| [`culturing/`](culturing/)                         | A workbench of simulated petri dishes.                                            | `/experimenting/culturing/demo`             |
| [`sunfarming/`](sunfarming/)                       | A small cel-shaded game about building a solar farm.                              | `/experimenting/sunfarming/demo`            |
| [`atmospheric-workbench/`](atmospheric-workbench/) | A sky on a bench: clouds to shape, and halos and rainbows traced a ray at a time. | `/experimenting/atmospheric-workbench/demo` |
| [`reality-map/`](reality-map/)                     | A diagram of what is inside what, to turn around or zoom through level by level.  | `/experimenting/reality-map/demo`           |
| [`flatland/`](flatland/)                           | A game that climbs from a point to a fourth dimension, after Abbott's _Flatland_. | `/experimenting/flatland/demo`              |

Each experiment also has a page about it at `/experimenting/{slug}`, which is
its `is.dame.experiment` record: the description, a picture, the button to the
demo and the reactions.

## How it fits together

The repo root is an npm workspace (`"workspaces": ["experiments/*"]` in the
root `package.json`). One `npm install` at the root installs the site's
dependencies and every experiment's, and links each experiment into
`node_modules` under its package name, so the site can write:

```js
import Sunfarming, { TITLE, PITCH } from '@dame-is/sunfarming';
```

An experiment's folder looks like this:

```
experiments/<name>/
  package.json        its name (@dame-is/<name>), dependencies and scripts
  README.md           what it is, how it works, what might come next
  og.jpg              its share image, 1200×630
  index.html          the standalone page
  standalone/         the standalone entry: mounts the experiment full-window
  vite.config.js      the standalone build
  src/
    index.js          the front door: what a host may import
    meta.js           its title and pitch, importable without loading the rest
    …                 everything else, private to the experiment
```

Two rules keep a folder portable:

- **The site imports only what `package.json`'s `exports` offers.** That is
  the component, `meta` (plain strings, so a route table or a page head can
  read them without pulling in a 3D engine), and `og.jpg`.
- **The experiment imports nothing from outside its folder** except what its
  own `package.json` lists. It brings its own styles and reads none of the
  site's tokens or fonts, so it looks the same embedded as it does alone.

Sunfarming, Reality map and Flatland keep both. Culturing keeps the first and bends the second, on
purpose: it was built as a page of the site and is dressed in the site's kit.
What it borrows goes through exactly two files (`src/host.js` for four
components, `standalone/host.css` for the base stylesheets), so the list of
what would have to leave with it is short and written down. The atmospheric
workbench does the same, through the same two files. An experiment that
wants the site's look should do the same; one that doesn't should bring its
own, as Sunfarming does.

## Working on one

From the repo root:

```
npm run dev -w @dame-is/sunfarming      # the experiment alone (:5180; culturing is :5181, atmospheric-workbench :5182, reality-map :5183, flatland :5184)
npm test -w @dame-is/sunfarming         # its own tests
npm run build -w @dame-is/sunfarming    # standalone build, into its dist/
npm run dev                              # the site, with every experiment embedded
```

Or `cd` into the folder and use `npm run dev`, `npm test` and `npm run build`
directly. The root's `npm test` and `npm run lint` cover the experiments too.

## Adding one

1. **Make the folder.** Copy the shape above. Name the package
   `@dame-is/<name>`, list what it depends on, and export a React component
   from `src/index.js` and a `TITLE` and `PITCH` from `src/meta.js`.
   Put a share image at `og.jpg` and add `"./og.jpg": "./og.jpg"` to
   `exports` (see [`CLAUDE.md`](CLAUDE.md), "Its share image").
2. **Install.** Add `"@dame-is/<name>": "*"` to the root `package.json`'s
   dependencies and run `npm install` at the root, which links it and updates
   the lockfile.
3. **Give it a page on the site.** A file in `src/pages/` and a lazy route
   for it at `/experimenting/<name>/demo` in `src/App.jsx`. An experiment takes the whole window: render it
   alone, hand it a way back out, the way
   [`src/pages/RealityMap.jsx`](../src/pages/RealityMap.jsx) and
   [`src/pages/Culturing.jsx`](../src/pages/Culturing.jsx) do, and add its
   name to `BUILT_IN_EXPERIMENTS` (with `immersive: true`) so the site stands
   its own interface down there. The other kind, a page of the site with the experiment on it
   ([`ExperimentPage`](../src/components/ExperimentPage.jsx), as
   [`src/pages/AtmosphericWorkbench.jsx`](../src/pages/AtmosphericWorkbench.jsx)
   uses), is from before that was the rule, and is for when it is asked for.
4. **Register the address.** A built-in demo lives at
   `/experimenting/<name>/demo`, under its experiment's page, so the router
   and the edge have to be told it is a page. The list is in
   [`lexicons/EXPERIMENTING.md`](../lexicons/EXPERIMENTING.md#experiments-built-into-the-site);
   a test in `src/lib/experiments.test.js` fails until every part of it is
   done.
5. **Put it on the bench.** It needs an `is.dame.experiment` record whose
   `url` is the demo's full address
   (`https://dame.is/experimenting/<name>/demo`). That record is what lists
   it at `/experimenting`, gives it a page at `/experimenting/<name>` (or
   whatever slug it is given) and collects its reactions. Once the change is
   deployed, **Content → Experimenting** in the admin lists every built-in
   experiment that has no record yet, and **Add to the bench** opens a record
   filled in from its package (title, slug, description from `PITCH`, link,
   and the demo's share image as its picture) to check and create.

## Taking one out

To make an experiment its own repository:

```
cp -r experiments/sunfarming ../sunfarming
cd ../sunfarming
npm install
npm run dev
```

That is all of it: the folder has no dependency on this repo. (It will write
its own lockfile on that first install; inside this repo it shares the root's.)
Culturing needs one more step, because of what it borrows from the site; its
[README](culturing/README.md#what-it-borrows-from-the-site) lists it.

To deploy one on its own without moving it, point a host at the folder. On
Vercel that is a second project on this same repository with **Root Directory**
set to `experiments/<name>`, the Vite preset, and `dist` as the output.
Sunfarming's standalone build uses relative asset paths, so its `dist/` can
also be dropped under any path of any static host.

Once an experiment has moved out, the site can keep its page by depending on
the published package instead of the workspace one, or drop the page and point
the experiment's record at the new address.
