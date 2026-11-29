// /experimenting/reality-map: a diagram of what is inside what, in three
// dimensions.
//
// The diagram is three triangles of circles, each row named: Multiverse at
// the top, Country at the foot of the first triangle, Cell at the foot of the
// second, and "(?)" three times at the foot of the third. Here it has two
// views: a simulation that rides through every level, each one a drawing of
// the thing it names, which it opens on, and the diagram as tetrahedra that
// can be turned.
//
// Nothing of it is in this file, or anywhere under src/. It is a package of
// its own in experiments/reality-map, and the site reaches it only through the
// package's front door. See experiments/README.md.
//
// Like every experiment unless there is a reason otherwise, it has the whole
// window: the site's bars, dock and inspect layer are not drawn here
// (App.jsx, on isImmersiveExperimentPath). What the site adds is what the
// experiment can't know: where "out" is, and where to say what you made of
// it.

import { useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import RealityMap, { TITLE } from '@dame-is/reality-map';
import AtUriHead from '../components/AtUriHead.jsx';
import { useExperimentForPage } from '../hooks/useExperimentForPage.js';
import { rkeyFromAtUri } from '../lib/atproto.js';
import {
  EXPERIMENTING_PATH,
  REALITY_MAP_PATH,
  experimentPath,
} from '../lib/experiments.js';

export default function RealityMapPage() {
  const record = useExperimentForPage(REALITY_MAP_PATH);
  const navigate = useNavigate();
  const exit = useCallback(() => navigate(EXPERIMENTING_PATH), [navigate]);
  const react = record
    ? `${experimentPath(rkeyFromAtUri(record.uri))}#react`
    : null;
  // ?view=diagram opens on the diagram. While more than one way of drawing the
  // diagram is being tried, ?take= picks one.
  const [params] = useSearchParams();

  return (
    <>
      <AtUriHead title={`${TITLE} — dame.is experimenting`} />
      <RealityMap
        fill
        onExit={exit}
        exitLabel="dame.is"
        reactHref={react}
        view={params.get('view') || undefined}
        take={params.get('take') || undefined}
      />
    </>
  );
}
