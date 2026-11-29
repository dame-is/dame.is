// The sheet that says what a level is: the opening of its Wikipedia article
// and a link to the rest (src/articles.js, written by scripts/wikipedia.mjs).
//
// It is a <dialog>, opened as a modal, so the browser does the hard parts:
// it sits above everything, holds the focus, closes on Escape, and hands the
// focus back to the name that opened it.

import { useEffect, useId, useRef } from 'react';
import { ARTICLES } from './articles.js';
import { LEVELS } from './levels.js';

export default function Info({ level, onClose }) {
  const ref = useRef(null);
  const heading = useId();
  const open = level >= 0;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const close = () => ref.current?.close();
  const articles = open ? ARTICLES[level] : [];

  return (
    <dialog
      ref={ref}
      className="reality-map-info"
      aria-labelledby={heading}
      onClose={onClose}
      // The dialog itself is only hit where its body isn't: on the dimmed
      // page round it.
      onClick={(event) => event.target === ref.current && close()}
    >
      {open && (
        <div className="reality-map-info-body">
          <div className="reality-map-info-head">
            <h2 id={heading}>{LEVELS[level].name}</h2>
            <button type="button" className="reality-map-link" onClick={close}>
              Close
            </button>
          </div>
          {articles.length === 0 && (
            <p>
              The diagram leaves this level as a question mark. Nobody knows
              what is here, or whether anything is.
            </p>
          )}
          {articles.map((article) => (
            <section key={article.title}>
              {articles.length > 1 && <h3>{article.title}</h3>}
              <p>{article.extract}</p>
              <p>
                <a
                  className="reality-map-link reality-map-info-more"
                  href={article.url}
                  target="_blank"
                  rel="noreferrer noopener"
                >
                  {article.title} on Wikipedia <span aria-hidden="true">↗</span>
                </a>
              </p>
            </section>
          ))}
          {articles.length > 0 && (
            <p className="reality-map-info-credit">
              Text from Wikipedia, under{' '}
              <a
                href="https://creativecommons.org/licenses/by-sa/4.0/"
                target="_blank"
                rel="noreferrer noopener"
              >
                CC BY-SA 4.0
              </a>
              .
            </p>
          )}
        </div>
      )}
    </dialog>
  );
}
