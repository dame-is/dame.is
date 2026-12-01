// What each experiment built into the site says about itself, for the admin.
//
// Every experiment's package offers a `meta` (its title and pitch as plain
// strings, importing nothing), and this reads them so the admin can fill in a
// record for an experiment that is in the repo but has none yet (Experimenting
// in the admin, "Add to the bench"). It lives here rather than in
// lib/experiments.js because the edge imports that module and keeps itself
// free of packages; only the admin needs the words.
//
// A new experiment is added here along with its entry in BUILT_IN_EXPERIMENTS;
// src/admin/builtInExperiments.test.js fails until it is.

import * as culturing from '@dame-is/culturing/meta';
import * as sunfarming from '@dame-is/sunfarming/meta';
import * as atmosphericWorkbench from '@dame-is/atmospheric-workbench/meta';
import * as realityMap from '@dame-is/reality-map/meta';
import * as flatland from '@dame-is/flatland/meta';
import { BUILT_IN_EXPERIMENTS, builtInRecordDraft } from '../lib/experiments.js';

/** Each built-in's own meta, by name. */
export const BUILT_IN_META = Object.freeze(
  Object.fromEntries(
    [culturing, sunfarming, atmosphericWorkbench, realityMap, flatland].map((meta) => [meta.SLUG, meta]),
  ),
);

/** A built-in's title, as its package gives it. */
export function builtInTitle(name) {
  return BUILT_IN_META[name]?.TITLE || name;
}

/** The record the admin fills in for a built-in, or null for any other name. */
export function builtInDraft(name) {
  const meta = BUILT_IN_META[name];
  if (!meta || !BUILT_IN_EXPERIMENTS.some((e) => e.name === name)) return null;
  return builtInRecordDraft(name, { title: meta.TITLE, pitch: meta.PITCH });
}
