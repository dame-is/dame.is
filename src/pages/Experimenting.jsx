import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import PageShell from '../components/PageShell.jsx';
import FlatLedger from '../components/FlatLedger.jsx';
import SectionViewSwitch from '../components/SectionViewSwitch.jsx';
import { CreatingPlatesSkeleton, FlatLedgerSkeleton } from '../components/Skeleton.jsx';
import { useLiveFeed } from '../hooks/useLiveFeed.js';
import { usePageContent } from '../hooks/usePageContent.js';
import { useSectionView } from '../hooks/useSectionView.js';
import { useAtprotoSession } from '../hooks/useAtprotoSession.jsx';
import { useExperimentPicture } from '../hooks/useExperimentPicture.js';
import { smartenText } from '../lib/smartPunctuation.js';
import { formatYear } from '../lib/time.js';
import {
  experimentDate,
  experimentKind,
  experimentPath,
  experimentStatus,
  isDraftExperiment,
  listExperiments,
} from '../lib/experiments.js';
import { fetchExperimentRecords } from '../lib/experimentReactions.js';
import { ME_DID, EXPERIMENT_NSID } from '../config.js';
import '../components/Feed.css';
import './Creating.css';
import './Experimenting.css';

/** Where the owner writes a new one: the admin's editor for the collection. */
const NEW_EXPERIMENT_HREF = `/admin?c=${encodeURIComponent(EXPERIMENT_NSID)}&mode=new`;

/**
 * The bench: quick prototypes and concepts, newest first, in the same two
 * views as the portfolio. Plates are a picture of each with its kind, year
 * and title; the index is the ledger, a title a line. Either leads to the
 * experiment's own page, which has the description, the way to the demo and
 * the reactions.
 *
 * An experiment is an `is.dame.experiment` record on my repo. The page paints
 * from the build's snapshot and confirms against the PDS, as the other
 * record-backed pages do.
 */
export default function Experimenting() {
  const { title, intro } = usePageContent('experimenting');

  const { items: records, status } = useLiveFeed({
    name: 'experimenting',
    strategy: 'snapshot-first',
    fetchLive: async () => ({ experiments: await fetchExperimentRecords() }),
    mapItems: (data) => (Array.isArray(data?.experiments) ? data.experiments : null),
  });

  // The owner sees their drafts here, and the way in to write another.
  const { did, restore } = useAtprotoSession();
  useEffect(() => {
    restore();
  }, [restore]);
  const isOwner = did === ME_DID;
  const list = useMemo(
    () => listExperiments(records, { includeDrafts: isOwner }),
    [records, isOwner],
  );

  const [view, setView] = useSectionView('experimenting', 'plates');
  const ledger = view === 'index';
  const loading = status === 'loading';

  return (
    <PageShell
      title={title}
      intro={intro}
      atUri={`at://${ME_DID}/is.dame.page/experimenting`}
      headTitle="dame.is experimenting"
    >
      {isOwner && (
        <p className="experiment-owner-line">
          <Link className="btn btn--sm" to={NEW_EXPERIMENT_HREF}>
            Post an experiment
          </Link>
          <span className="gutter">Only you can see this.</span>
        </p>
      )}
      <SectionViewSwitch view={view} onChange={setView} label="View the experiments as" />
      {loading ? (
        ledger ? (
          <FlatLedgerSkeleton rows={4} kinded timeWidth="2.5rem" label="Loading the experiments" />
        ) : (
          <CreatingPlatesSkeleton cells={4} />
        )
      ) : status === 'error' ? (
        // Neither the snapshot nor the PDS answered. That is not an empty
        // bench, and saying so would tell a reader it was.
        <p className="feed-empty">
          Couldn&rsquo;t load the experiments right now.{' '}
          <button type="button" onClick={() => window.location.reload()}>
            Refresh
          </button>
        </p>
      ) : list.length === 0 ? (
        <div className="empty-note experiment-empty">
          <p className="experiment-empty-eyebrow">{EXPERIMENT_NSID} · no records yet</p>
          <p className="experiment-empty-line">
            Nothing on the bench yet. The first experiment will land here.
          </p>
        </div>
      ) : ledger ? (
        // The index: the ledger with the year as its folio, printed once per
        // run with a dotted leader down to the run's last experiment, as the
        // portfolio's index does.
        <FlatLedger
          rows={list.map((r, i) => {
            const year = yearOf(r);
            const prev = i > 0 ? yearOf(list[i - 1]) : null;
            return {
              key: r.uri,
              href: experimentPath(r),
              title: smartenText(r.value.title),
              kind: experimentKind(r.value) || null,
              secondary: isDraftExperiment(r.value) ? 'draft' : null,
              time: year ? String(year) : null,
              runCont: year != null && year === prev,
              nsid: EXPERIMENT_NSID,
              atUri: r.uri,
              cid: r.cid || null,
            };
          })}
        />
      ) : (
        <ul className="creating-plates reveal-stagger">
          {list.map((r) => (
            <ExperimentPlate key={r.uri} record={r} />
          ))}
        </ul>
      )}
    </PageShell>
  );
}

/** The year it was posted, the bench's folio, as the portfolio's is. */
function yearOf(record) {
  const y = Number(formatYear(experimentDate(record)));
  return y || null;
}

/**
 * One experiment as a plate, the way the portfolio draws a work: its picture
 * whole in a 3:2 mount, then "prototype · 2026" and the title. With no
 * picture, or one that won't load, a title page stands in. A status other
 * than open, and a draft (only the owner sees those), join the kind line.
 */
function ExperimentPlate({ record }) {
  const v = record.value;
  const picture = useExperimentPicture(v);
  const [broken, setBroken] = useState(false);
  const title = smartenText(v.title);
  const kind = experimentKind(v);
  const year = yearOf(record);
  const status = experimentStatus(v);
  const line = [
    kind,
    status.key !== 'open' ? status.label.toLowerCase() : null,
    isDraftExperiment(v) ? 'draft' : null,
    year,
  ].filter(Boolean);
  return (
    <li
      className="creating-plate"
      data-nsid={EXPERIMENT_NSID}
      data-atproto=""
      data-at-uri={record.uri}
    >
      <Link to={experimentPath(record)} className="creating-plate-link">
        {picture && !broken ? (
          <img
            className="creating-plate-cover"
            src={picture.url}
            alt={picture.alt}
            loading="lazy"
            onError={() => setBroken(true)}
          />
        ) : (
          <div className="creating-plate-title-page" aria-hidden="true">
            <span className="creating-plate-tp-kind">{kind}</span>
            <span className="creating-plate-tp-title">{title}</span>
            <span className="creating-plate-tp-year">{year}</span>
          </div>
        )}
        <span className="creating-plate-caption">
          <span className="creating-plate-kind">{line.join(' · ')}</span>
          <span className="creating-plate-title">{title}</span>
        </span>
      </Link>
    </li>
  );
}
