// The game on its own: the whole window, no site around it.
//
// This file and ../index.html are all that the standalone build adds. A host
// site never loads them; it imports the component from ../src/index.js.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Flatland from '../src/index.js';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Flatland
      fill
      onReady={(game) => {
        // In development the running game is on the console as `flatland`.
        if (import.meta.env.DEV) window.flatland = game;
      }}
    />
  </StrictMode>,
);
