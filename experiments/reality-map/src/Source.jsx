// The sheet that shows the diagram this is drawn from, and where it was
// found. It opens from the button beside the views, and is a modal <dialog>
// for the same reasons as the level sheet (Info.jsx).

import { useEffect, useId, useRef } from 'react';
import original from './original.jpg';

// Who made it, and where it first appeared, isn't known. This is where it
// was found.
const FOUND = 'https://are.na/block/17869064';

export default function Source({ open, onClose }) {
  const ref = useRef(null);
  const heading = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal?.();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const close = () => ref.current?.close();

  return (
    <dialog
      ref={ref}
      className="reality-map-info reality-map-info--source"
      aria-labelledby={heading}
      onClose={onClose}
      onClick={(event) => event.target === ref.current && close()}
    >
      {open && (
        <div className="reality-map-info-body">
          <div className="reality-map-info-head">
            <h2 id={heading}>The original diagram</h2>
            <button type="button" className="reality-map-link" onClick={close}>
              Close
            </button>
          </div>
          <p className="reality-map-info-credit">
            Creator and source unknown.{' '}
            <a href={FOUND} target="_blank" rel="noreferrer noopener">
              Found on Are.na <span aria-hidden="true">↗</span>
            </a>
          </p>
          <img
            className="reality-map-original"
            src={original}
            width="295"
            height="552"
            alt="Three triangles of small circles, one above the other, each row named, from Multiverse at the top down to three question marks."
          />
        </div>
      )}
    </dialog>
  );
}
