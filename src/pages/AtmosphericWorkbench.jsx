// /experimenting/atmospheric-workbench/demo: a sky on a bench.
//
// Three benches share one stage. On the first there are clouds to pick up
// and reshape on a turntable. On the second there is ice in the air and
// rain across from the sun, and the halos and bows they make are traced a
// ray at a time. On the third is one prism, crystal or raindrop with a beam
// of light through it, which is where the angles in the sky come from.
//
// It is an experiment, and its demo lives under the experiment's own page
// (ATMOSPHERIC_WORKBENCH_PATH in lib/experiments.js).
// What makes it an entry on the bench is an `is.dame.experiment` record whose
// "Try it" points here, and reactions are taken on that record's page.
//
// The workbench itself is a package of its own,
// experiments/atmospheric-workbench. This file is only the page around it.
// See experiments/README.md.

import AtmosphericWorkbench, {
  PITCH,
  TITLE,
} from '@dame-is/atmospheric-workbench';
import ExperimentPage from '../components/ExperimentPage.jsx';

export default function AtmosphericWorkbenchPage() {
  return (
    <ExperimentPage title={TITLE} intro={PITCH}>
      <AtmosphericWorkbench />
    </ExperimentPage>
  );
}
