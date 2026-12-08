// The page round an experiment that is built into the site: its title, its
// pitch and the way back up to the bench. What goes inside is the experiment
// itself.
//
// Such a page is not a record. What puts it on the bench is an ordinary
// `is.dame.experiment` record whose "Try it" points here, and reactions are
// taken on that record's page, not on this one. See
// lexicons/EXPERIMENTING.md, "Experiments built into the site".
//
// An experiment that takes the whole window (a game) has no page round it and
// doesn't use this: see pages/Sunfarming.jsx.

import { Link } from 'react-router-dom';
import PageShell from './PageShell.jsx';
import { EXPERIMENTING_PATH } from '../lib/experiments.js';

export default function ExperimentPage({ title, intro, children }) {
  return (
    <PageShell
      title={title}
      intro={intro}
      facts={
        <span>
          <Link to={EXPERIMENTING_PATH}>An experiment</Link>
        </span>
      }
      headTitle={`${title} — dame.is experimenting`}
    >
      {children}
    </PageShell>
  );
}
