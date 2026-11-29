// The experiment on its own: the whole window, no site around it.
//
// This file and ../index.html are all that the standalone build adds. A host
// site never loads them; it imports the component from ../src/index.js.

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import Nesting from '../src/index.js';

// While more than one way of drawing it is being tried, ?take= picks one.
const take =
  new URLSearchParams(window.location.search).get('take') || undefined;

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <Nesting fill take={take} />
  </StrictMode>,
);
