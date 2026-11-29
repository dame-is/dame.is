// The experiment on its own: the whole window, no site around it.
//
// This file and ../index.html are all that the standalone build adds. A host
// site never loads them; it imports the component from ../src/index.js.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import RealityMap from '../src/index.js';

// ?view=diagram opens on the diagram. While more than one way of drawing the
// diagram is being tried, ?take= picks one. In development ?react= stands in
// for a host's link to reactions, to see where it sits.
const params = new URLSearchParams(window.location.search);

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <RealityMap
      fill
      view={params.get('view') || undefined}
      take={params.get('take') || undefined}
      reactHref={(import.meta.env.DEV && params.get('react')) || null}
    />
  </StrictMode>,
);
