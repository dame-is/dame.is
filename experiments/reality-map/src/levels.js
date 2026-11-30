// What the diagram says, top to bottom. It is three triangles: each starts
// from one node of the row above it, so the second and third have no row of
// one. The names, the question marks included, are the diagram's own.

export const GROUPS = Object.freeze([
  Object.freeze([
    'Multiverse',
    'Universe',
    'Supercluster complex',
    'Galactic supercluster',
    'Galactic cluster',
    'Galaxy',
    'Star system',
    'Planet',
    'Continent',
    'Country',
  ]),
  Object.freeze([
    'State or Province',
    'City, Town or Village',
    'Local community',
    'Family',
    'Person',
    'Organ system',
    'Organ',
    'Tissue',
    'Cell',
  ]),
  Object.freeze([
    'Organelle',
    'Molecule',
    'Atom',
    'Hadrons & Electrons',
    'Quarks & Gluons',
    'Strings (?)',
    '(?)',
    '(?)',
    '(?)',
  ]),
]);

/** Rows in one triangle, counting the node it grows from. */
export const ROWS = 10;

/**
 * Every level in order: its name, which triangle it is in (`group`) and which
 * row of that triangle (`layer`, 1 at the tip).
 */
export const LEVELS = Object.freeze(
  GROUPS.flatMap((names, group) =>
    names.map((name, i) =>
      Object.freeze({ name, group, layer: i + 1 + (group ? 1 : 0) }),
    ),
  ),
);

/** Where both views open: Planet, with plenty above it and below. */
export const START = LEVELS.findIndex((l) => l.name === 'Planet');
