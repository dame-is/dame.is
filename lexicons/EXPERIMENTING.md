# Experimenting lexicons

`/experimenting` is where quick prototypes and half-formed concepts go up
before they are finished, to find out what people make of them. An experiment
lives on the host's PDS; every reaction to it lives on the **reactor's** PDS.
No central database holds the reactions: they are assembled at read time from
backlinks, the same way the [guestbook](GUESTBOOK.md) assembles its signatures.

```
is.dame.experiment                ← on MY repo: one record per experiment
        ▲
        │ subject (at-uri)
        │
is.dame.experiment.reaction       ← on EACH VISITOR's repo: their reaction
  { subject, reaction, text?, createdAt }
```

## The two records

### `is.dame.experiment` — an experiment

One record per experiment, keyed by TID, on the host's repo. It renders on the
bench at `/experimenting` and on a page of its own at `/experimenting/{slug}`.

| field       | what it is                                                                                |
| ----------- | ----------------------------------------------------------------------------------------- |
| `title`     | Required.                                                                                 |
| `slug`      | The page's address. Unset: the built-in demo's name its `url` leads to, else the rkey.     |
| `pitch`     | The description, a sentence or two (≤600 graphemes). "Description" in the admin.          |
| `kind`      | `concept`, `prototype` or `sketch` (open set): how far along it is.                       |
| `url`       | Where it can be tried. Becomes the "Try it" button; only `http(s)` is ever linked.        |
| `imageFrom` | Where the picture comes from: `demo` (the og:image at `url`), `upload` (`image`) or `none`. |
| `image`     | An uploaded picture, a blob (`imageAlt` is the alt text of whichever picture shows).      |
| `content`   | An optional longer write-up, a `pub.leaflet.content` body like a blog post's.             |
| `ask`       | The question set above the reaction buttons. Default: "What do you make of it?"           |
| `status`    | `open` (taking reactions, the default), `pursuing` (being built) or `shelved`.            |
| `draft`     | Hidden from everyone but the owner while true; takes no reactions.                        |
| `hidden`    | At-uris of reactions the host has tucked out of display. See [Moderation](#moderation).   |

Write one in the admin: **Content → Experimenting → New**
(`/admin?c=is.dame.experiment&mode=new`), or from the "Post an experiment"
button the owner sees on `/experimenting`.

The slug is the address because the record key can't be: every reaction
points at the record's at-uri, and a record can't be renamed without a new
key, which would orphan them all. So the key stays, the slug changes, and
`/experimenting/{rkey}` forwards to `/experimenting/{slug}`. A slug left
blank is made from the title when the record is saved, and whatever is typed
is folded into lowercase letters, digits and hyphens (`cleanSlug`). An old
slug stops answering once it is changed; nothing keeps a list of them.

`imageFrom` left unset means the upload when there is one and the demo's
share image otherwise. A built-in demo's share image is a file of this site
(below). Any other page's is its og:image, read through `/api/unfurl` when
the bench or the experiment's page is opened.

### `is.dame.experiment.reaction` — a reaction

One record per reaction, written to the **visitor's own repo** when they react.
`subject` is the experiment's at-uri; `reaction` is the verdict:

| `reaction` | the button    | what it says                       |
| ---------- | ------------- | ---------------------------------- |
| `up`       | More of this  | Build it. I'd want this.           |
| `down`     | Not for me    | Doesn't land for me.               |

An upvote and a downvote; the buttons' words are the site's, and can change
without touching a record. `text` is an optional note (≤300 graphemes).
`reaction` is an open string in the lexicon, so a record carrying some other
word is still a reaction: it is counted as "other" and shown in its own word,
never dropped.

Until 2026-11-29 there were three verdicts, stored as `more`, `curious` and
`pass`. Records already written keep their words, and the reader takes `more`
as `up` and `pass` as `down` (`reactionFor` in
[`src/lib/experiments.js`](../src/lib/experiments.js)). `curious` was neither,
so it counts as "other" and reads as "said “curious”". A visitor who changes
an old reaction, or saves a note on it, writes it again in the new words.

**One reaction per person per experiment.** Nothing in the protocol enforces
that, so the reader does: for each account only the newest record pointing at
an experiment counts (`latestPerPerson` in
[`src/lib/experiments.js`](../src/lib/experiments.js)). The page keeps it tidy
on the way in, too: changing a reaction writes the new record and then deletes
the one it replaces, and "Take it back" deletes it.

## Experiments built into the site

An experiment's `url` can point anywhere. When the thing to try is a page of
this site, the demo runs under its experiment's page, at
`/experimenting/{name}/demo`. There are four: `culturing`, a bench of
simulated petri dishes ([`experiments/culturing/`](../experiments/culturing/)),
`sunfarming`, a small game about a solar farm
([`experiments/sunfarming/`](../experiments/sunfarming/)),
`atmospheric-workbench`, a sky on a bench
([`experiments/atmospheric-workbench/`](../experiments/atmospheric-workbench/)),
and `reality-map`, a diagram of what is inside what that can be turned
around ([`experiments/reality-map/`](../experiments/reality-map/)). They are listed in
`BUILT_IN_EXPERIMENTS` in [`src/lib/experiments.js`](../src/lib/experiments.js).

Until 2026-11-29 the demos sat at `/experimenting/{name}`. That is the
experiment's own page now: a record whose `url` still names the old address
is read as naming the demo, and with no record for it, the address forwards to
the demo (a 307 at the edge, a redirect in the app).

- The demo's path comes from its entry in `BUILT_IN_EXPERIMENTS` and is
  listed in `EXPERIMENT_PAGE_PATHS`. The router gives it its own route, and
  the edge serves it as a page (with its own entry in `og/pages.js`) whose
  og:image is the demo's share image.
- The demo is not a record. What puts it on the bench is an ordinary
  `is.dame.experiment` record whose `url` is the demo's full address, for
  example `https://dame.is/experimenting/culturing/demo`, so "Try it" opens
  it. That record's page answers to the demo's name (`/experimenting/culturing`)
  until it is given a slug of its own.
- Each ships a share image, `og.jpg` at its package root (1200×630, exported
  as `@dame-is/{name}/og.jpg`). The site's build serves it at
  `/data/experiments/{name}.jpg` (`demoImagePath`; the plugin is in
  `vite.config.js`).
- The page finds that record by the address (`experimentForPage`, through
  the hook `useExperimentForPage`) and links to its reactions. Until one is
  posted it only links back to the bench.
- A demo takes the whole window, so it has no page round it: its entry in
  `BUILT_IN_EXPERIMENTS` says `immersive: true`, which puts its path in
  `IMMERSIVE_EXPERIMENT_PATHS`, and on such a path `App.jsx` draws
  none of the site's interface (the bars, the dock, the inspect layer, the
  owner's tools) and the site's single-key shortcuts stand down. The
  experiment is handed a way back out instead, and the address of its
  reactions once there is a record.
  [`src/pages/RealityMap.jsx`](../src/pages/RealityMap.jsx) is the plainest of
  these. Sunfarming's way out goes to its record's page, so that leaving the
  game lands on its reactions.
- The atmospheric workbench is the exception, from before that was the rule.
  It is a page of the site with the workbench on it, and the page round it is
  [`src/components/ExperimentPage.jsx`](../src/components/ExperimentPage.jsx).

The experiment itself is a package of its own under
[`experiments/`](../experiments/), which the site imports and nothing more;
[`experiments/README.md`](../experiments/README.md) is that arrangement. What
the site has to be told about a new one's address is this. The tests
"is a page to the router, the crumbs and the edge" and "ships a share image"
in [`src/lib/experiments.test.js`](../src/lib/experiments.test.js) fail until
the first four are done and the image is there, and
[`src/admin/builtInExperiments.test.js`](../src/admin/builtInExperiments.test.js)
fails while a folder in `experiments/` isn't in `BUILT_IN_EXPERIMENTS` or
its meta isn't read:

| where                                          | what                                                   |
| ---------------------------------------------- | ------------------------------------------------------ |
| `src/lib/experiments.js`                       | its name in `BUILT_IN_EXPERIMENTS`, and `immersive`    |
| `src/App.jsx`                                  | a lazy route at `/experimenting/{name}/demo`           |
| `src/lib/breadcrumbs.js`, `og/routes.js`       | the same route, for the crumbs and the edge            |
| `og/pages.js`                                  | its title and description, for the head and card       |
| `og/llms.js`, `scripts/prefetch.mjs`           | the path, for `llms.txt` and the sitemap               |
| `experiments/{name}/og.jpg`, its `package.json` | the share image, and `"./og.jpg"` in its `exports`     |
| `src/admin/builtInExperiments.js`              | its `meta`, so the admin can fill in its record        |

`immersive: true` is the default for a new one; `false` is the atmospheric
workbench, which sits in a page of the site.

## How the reactions are read

The same three hops as the guestbook, in
[`src/lib/experimentReactions.js`](../src/lib/experimentReactions.js):

1. **Backlinks — [Constellation](https://constellation.microcosm.blue).**
   `blue.microcosm.links.getBacklinks` with `subject = at://…/is.dame.experiment/{rkey}`
   and `source = is.dame.experiment.reaction:subject`.
2. **Hydration — [Slingshot](https://slingshot.microcosm.blue)**, falling back
   to the reactor's own PDS.
3. **Identity** from the public Bluesky AppView (`app.bsky.actor.getProfiles`).

`scripts/prefetch.mjs` runs that walk at build time and writes the experiments
and their reactions to `public/data/experimenting.json`, so the bench paints
its tallies at once. On a visit the browser asks the index again, and because a
reaction record is replaced rather than edited, any reaction whose at-uri it
already holds is taken as read: a visit costs one backlinks request per
experiment, plus one record fetch for each reaction left since the build.

The signed-in visitor's **own** reactions are read straight from their repo
instead (`fetchMyReactions`). The backlink index can trail a write or a delete
by a few seconds, which on a page whose buttons say "you chose this" is long
enough to be wrong; their repo answers at once and is the truth about what
they said.

## Signing in to react

Reacting uses the site's atproto OAuth client. A visitor who signs in from
`/experimenting` is asked for a granular scope,
`repo:is.dame.guestbook.entry repo:is.dame.experiment.reaction`: write access to
their reactions here and their guestbook signature, and nothing else. (Both,
because an account holds one session on this site; granting reactions alone
would take the guestbook permission away from someone who had already signed
the book.) The union of every scope the client may request is declared in
`src/lib/oauthClient.js` and served by `api/client-metadata.js`; the two must
stay in step, and a test holds them to it. (A visitor who signs in from the
Sunfarming game to post a result is asked for those two and one more; see
[SUNFARMING.md](SUNFARMING.md).)

- **Signed out.** Picking a verdict opens a line for a handle. The reaction
  waits in `sessionStorage` across the hop to the visitor's PDS and is written
  on the way back, with no second tap. A sign-in that fails clears it; one left
  waiting longer than fifteen minutes is dropped.
- **Signed in.** A tap is the whole act: the reaction is written at once.
- **Signed in from before `/experimenting` existed** (a guestbook signer). Their
  session can only write guestbook entries, so the page checks the session's
  scope first and sends them to approve the one new permission, once, instead
  of letting the write be refused.

## Moderation

- A visitor can **take their reaction back** at any time; it is their record.
- The host can't delete a visitor's record, only decline to show it. That is
  the experiment's **`hidden`** list: reactions named there are left out of the
  tally and the list. The owner, signed in, gets a hide / unhide control beside
  each reaction on the experiment's own page; it is a `putRecord` on the
  experiment with a CID swap, so two edits can't silently undo each other.
- A **note** the language filter flags ([`src/lib/profanity.js`](../src/lib/profanity.js))
  isn't shown publicly. The verdict it came with still counts.
- Nothing is collected beyond what the reactor writes: a verdict and, if they
  choose, a note.
