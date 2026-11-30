// /experimenting/flatland: a game that climbs through the dimensions.
//
// After Edwin Abbott's Flatland (1884). You start as a point with nowhere to
// go, and become a line, a square, a cube and something past a cube, each
// level ending at a thing that only the next dimension up can get past. There
// is also a small town of Flatland to roam freely.
//
// Nothing of the game is in this file, or anywhere under src/. It is a
// package of its own in experiments/flatland, with its own stylesheet, its
// own tests and its own standalone build, and the site reaches it only
// through the package's front door. See experiments/README.md.
//
// A game wants the whole window, so this is not a page with a game on it: the
// game is all there is. The site's bars, dock and inspect layer are not drawn
// here at all (App.jsx, on isImmersiveExperimentPath), and what the site adds
// is the one thing the game can't know: where "out" is.

import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import Flatland, { TITLE } from '@dame-is/flatland';
import AtUriHead from '../components/AtUriHead.jsx';
import { useExperimentForPage } from '../hooks/useExperimentForPage.js';
import { rkeyFromAtUri } from '../lib/atproto.js';
import {
  EXPERIMENTING_PATH,
  FLATLAND_PATH,
  experimentPath,
} from '../lib/experiments.js';

export default function FlatlandPage() {
  // The way back out. It goes to the experiment's own page, where the idea is
  // written up and there is somewhere to say what you made of it; until a
  // record has been posted for the game, to the bench.
  const record = useExperimentForPage(FLATLAND_PATH);
  const navigate = useNavigate();
  const out = record
    ? experimentPath(rkeyFromAtUri(record.uri))
    : EXPERIMENTING_PATH;
  const exit = useCallback(() => navigate(out), [navigate, out]);

  return (
    <>
      <AtUriHead title={`${TITLE} — dame.is experimenting`} />
      <Flatland fill onExit={exit} exitLabel="dame.is" />
    </>
  );
}
