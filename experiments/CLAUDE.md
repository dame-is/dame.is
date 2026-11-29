# Experiments

How I want agents to build and change the experiments in this folder. [`README.md`](README.md) has the mechanics: the shape of a folder, the standalone build, and the steps to add one to the site. This covers what an experiment should be like to open and use. `agents/design.md` and `agents/code.md` apply here too.

Items marked *(inferred)* are Claude's reading of the experiments already here, written 2026-11-29, not something I've said. Confirm or cut them.

## It opens full screen

- Following an experiment's link from `/experimenting` puts it in the whole window. None of the site's chrome or page layout is drawn round it: no bars, no dock, no page title and intro above it.
- That is three things in code: the component takes a `fill` prop, its page in `src/pages/` renders it alone, and its path is in `IMMERSIVE_EXPERIMENT_PATHS` (README, "Adding one", step 3). [`src/pages/RealityMap.jsx`](../src/pages/RealityMap.jsx) is the plainest example.
- With the site's chrome gone, the experiment carries its own way out. The component takes `onExit` and `exitLabel` and keeps "Back to dame.is" where it can always be reached. It takes `reactHref` and links to it ("Say what you make of it") when the page has one to give. *(inferred from Culturing and Sunfarming, which take the same props)*
- The atmospheric workbench predates this and still sits in a page of the site. Don't copy that unless I ask for it.

## Phones first

- Design and test it on a phone held upright first, then make it good on a desktop. Both have to work. The phone comes first unless I say otherwise for a particular experiment.
- Start at 390px wide. A phone browser's own bars leave about 660px of height, not the 844 the screen has.
- Touch is the first input. Everything can be done with one finger, and nothing depends on hover, a right click, a wheel or a keyboard. Add those afterwards, for the desktop. *(inferred)*
- Tap targets are about 44px. Text that has to be read stays above about 12px, and when the drawing can't spare that, the thing picked is repeated somewhere larger. *(inferred from `agents/design.md` and from Reality map)*
- Keep clear of the notch and the home bar (`env(safe-area-inset-*)`), and stop the page behind from scrolling or bouncing under a drag (`touch-action`, `overscroll-behavior`). *(inferred)*
- Keep it quick to start on a phone connection. Don't bring a 3D engine for something a 2D canvas can draw, and load what is heavy only when it is needed. *(inferred)*
- Motion that plays by itself stops for `prefers-reduced-motion`, and nothing is drawn while the tab is hidden. *(inferred)*

## Checking one

- Run it alone (`npm run dev -w @dame-is/<name>`) and inside the site, at 390×700 and at 1440×900 or so, and show me screenshots of both.
- The site's dev server needs the prefetched data in `public/data/`. Without network access for `npm run prefetch`, check against `npm run build:offline` and `npm run preview` instead. *(noted by Claude, 2026-11-29)*
- Say what you couldn't check. A headless browser shows the layout; it doesn't show how a drag feels under a thumb or how fast a real phone draws it.

## Where this comes from

- What I asked for when the fourth experiment (Reality map) was added, 2026-11-29: experiments open full screen without the site's chrome and layout, and are designed for mobile first and desktop second unless I say otherwise.
- Everything marked *(inferred)* is Claude's, from the existing experiments and my design guide.
