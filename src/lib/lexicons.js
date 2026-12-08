// Templated form definitions for the lexicons used by dame.is.
//
// Each entry describes how the admin editor should render a record value.
// Anything not listed here falls back to a raw JSON editor. The templates are
// intentionally lightweight — they cover the everyday fields, and the JSON
// toggle inside the editor lets you reach anything they don't model.

import { COLLECTIONS, GUESTBOOK_NSID, BLOG_PUBLICATION } from '../config.js';
import { BLOCK_ORDERS, DEFAULT_BLOCK_ORDER } from './arena.js';
import { DEFAULT_NEWSLETTER_COPY } from './newsletterCopy.js';
import { cleanSlug } from './experiments.js';

/**
 * Field types understood by the form renderer:
 *
 *   - text:               single-line input
 *   - textarea:           multi-line input
 *   - markdown:           larger textarea, monospace
 *   - datetime:           ISO datetime; supports default: 'now'
 *   - tags:               comma-separated list, stored as string[]
 *   - json:               raw JSON; stored as parsed object/array
 *   - boolean:            checkbox
 *   - number:             numeric input
 *   - select:             dropdown; pass `options` as string[] or { value, label }[]
 *   - category:           text input + clickable suggestion chips (open string)
 *   - blocks:             pub.leaflet.content body editor — text/header/image/
 *                         website/code/list/bskyPost, with image uploads
 *   - publicationPicker:  dropdown of site.standard.publication records under
 *                         the signed-in user's DID; stores an at:// URI
 *   - arenaChannel:       an are.na channel; takes a pasted link or a slug,
 *                         stores the slug, and says which channel it found
 *   - arenaCover:         thumbnail grid of an are.na channel; stores one block
 *                         id (the gallery's cover)
 *   - arenaPins:          the same grid, multi-select and numbered; stores the
 *                         block ids to float to the top of the gallery
 *
 * Optional flags per field:
 *   - required        — must be present to submit
 *   - autoOnEdit      — datetime fields like `updatedAt` are auto-bumped on save
 *   - default         — initial value when creating a new record
 *   - supersededBy    — key of the field that wins over this one when it has
 *                       content, so the preview shows what the site will (used
 *                       by the profile's legacy markdown body, which defers to
 *                       its block body)
 *   - placeholder, maxLength, hint, suggestions
 *
 * Optional lexicon-level settings for a fixed rkey:
 *   - rkeyFrom        — key of a field a NEW record's rkey copies as it changes,
 *                       until the rkey is typed by hand
 *   - rkeyHint        — replaces the "Typical values" line under the rkey
 *
 * Optional lexicon-level hooks:
 *   - derive(record, { rkey }) — return a record with any rkey-derived fields
 *                                stamped (e.g. site.standard.document.path)
 *   - migrate(value)            — rewrite a legacy fetched value into the new
 *                                shape before it hits the form
 *   - stripLegacyKeys           — array of top-level keys to delete from the
 *                                outgoing record (used to clean up old fields
 *                                after auto-migration)
 */

const COMMON_TIMESTAMPS = [
  { key: 'createdAt', label: 'Created at', type: 'datetime', default: 'now', required: true },
  { key: 'updatedAt', label: 'Updated at', type: 'datetime', default: 'now', autoOnEdit: true },
];

export const LEXICONS = {
  [COLLECTIONS.now]: {
    label: 'Logging',
    summary: 'Short "what I am doing right now" status updates shown in the chrome bar and on /logging.',
    rkeyMode: 'tid',
    typeFieldValue: COLLECTIONS.now,
    fields: [
      { key: 'status', label: 'Status', type: 'text', required: true, placeholder: 'mothing, hiking, …' },
      ...COMMON_TIMESTAMPS,
    ],
  },

  [COLLECTIONS.creating]: {
    label: 'Created work (legacy)',
    summary:
      'Legacy portfolio type. New creative works are site.standard.document records in the portfolio publication — use "New creative work" above. Kept here to view/edit or migrate old records.',
    legacy: true,
    rkeyMode: 'tid',
    typeFieldValue: COLLECTIONS.creating,
    fields: [
      { key: 'title',    label: 'Title',    type: 'text', required: true },
      { key: 'slug',     label: 'Slug',     type: 'text', required: true },
      {
        key: 'category', label: 'Category', type: 'category',
        placeholder: 'art, software, writing, …',
        suggestions: ['art', 'software', 'writing', 'music', 'video', 'photography', 'design'],
      },
      { key: 'tags',     label: 'Tags',     type: 'tags' },
      { key: 'summary',  label: 'Summary',  type: 'textarea' },
      { key: 'content',  label: 'Body',     type: 'blocks' },
      ...COMMON_TIMESTAMPS,
    ],
    stripLegacyKeys: ['kind', 'body', 'bodyFormat', 'media', 'links'],
    migrate: migrateLegacyCreating,
  },

  // COLLECTIONS.blogging resolves to this NSID. One form serves both blog
  // posts and creative works — the publication you pick decides the surface:
  // the portfolio publication renders on /creating, anything else on /blogging.
  'site.standard.document': {
    label: 'Document',
    summary:
      'standard.site documents. Pick the portfolio publication to publish a creative work (rendered on /creating); pick the blog publication for a blog post (/blogging).',
    rkeyMode: 'tid',
    typeFieldValue: 'site.standard.document',
    fields: [
      { key: 'title',       label: 'Title',        type: 'text',     required: true },
      { key: 'description', label: 'Description',  type: 'textarea', hint: 'Shown in feed cards and search results.' },
      {
        key: 'site', label: 'Publication', type: 'publicationPicker', required: true,
        hint: 'Portfolio publication → /creating. Blog publication → /blogging.',
      },
      {
        key: 'path', label: 'Path (slug)', type: 'text', placeholder: '/my-work',
        hint: 'URL slug for /creating works. Leave blank to derive from the record key. Blog posts always use the record key — this field is ignored for the blog publication.',
      },
      {
        key: 'tags', label: 'Tags', type: 'tags',
        hint: 'For creative works the first tag is treated as the primary category.',
      },
      {
        key: 'coverImage', label: 'Cover image', type: 'image',
        hint: 'Optional thumbnail / hero shown on cards and at the top of the work.',
      },
      {
        key: 'draft', label: 'Draft — hidden from public feeds (admin still sees it)',
        type: 'boolean',
      },
      { key: 'publishedAt', label: 'Published at', type: 'datetime', default: 'now', required: true },
      { key: 'content',     label: 'Body',         type: 'blocks' },
      {
        key: 'commentsUri', label: 'Bluesky comments post', type: 'bskyThread',
        hint: 'Link a Bluesky post whose replies become this post’s comments. Paste its URL, at:// URI, or rkey.',
      },
      {
        key: 'links', label: 'Links', type: 'json',
        hint: 'Optional external links (standard.site union — raw JSON).',
      },
    ],
    // Stamp the URL slug from the record key.
    //
    // Blog posts are served and linked only at /blogging/{rkey} — the site
    // never routes a blog doc by its `path` (see resolveById in BlogPost.jsx
    // and resolveBlog in og/records.js, both rkey-matched). A custom path there
    // only desyncs the Standard Site canonical URL (publication.url + path) from
    // the URL the site actually serves, which silently breaks the Bluesky
    // "Standard Site" embed. So a blog-homed doc always takes the rkey as its
    // path, regardless of any slug typed in the editor.
    //
    // Portfolio works are different: /creating *does* route by `path` (workSlug),
    // so they keep a user-entered slug and only fall back to the rkey when blank.
    // The slug is stored with exactly one leading slash whatever was typed: the
    // site's own routing strips slashes and copes either way, but a Standard
    // Site consumer joins publication.url + path, and "my-work" made that
    // https://dame.is/creatingmy-work.
    derive: (record, { rkey }) => {
      if (!rkey) return record;
      if (record.site === BLOG_PUBLICATION)
        return { ...record, path: `/${rkey}` };
      const slug = String(record.path || '')
        .trim()
        .replace(/^\/+/, '');
      return { ...record, path: slug ? `/${slug}` : `/${rkey}` };
    },
  },

  [COLLECTIONS.page]: {
    label: 'Page content',
    summary: 'Named page bodies (home, about, posting, …). The rkey doubles as the page slug.',
    rkeyMode: 'fixed',
    rkeyPlaceholder: 'home, about, posting, …',
    typeFieldValue: COLLECTIONS.page,
    fields: [
      { key: 'title', label: 'Title', type: 'text' },
      { key: 'intro', label: 'Intro', type: 'textarea' },
      { key: 'body', label: 'Body (Markdown)', type: 'markdown' },
      ...COMMON_TIMESTAMPS,
    ],
  },

  [COLLECTIONS.newsletter]: {
    label: 'Newsletter',
    summary:
      'What the site says around the newsletter’s form, wherever it is: in a post, on /blogging, and on /blogging/subscribe. A singleton at "self", and every field is optional: an empty one is the site’s own sentence. The subscribe page’s title and intro are its page record, in the panel above.',
    rkeyMode: 'fixed',
    rkeyPlaceholder: 'self',
    rkeyDefault: 'self',
    typeFieldValue: COLLECTIONS.newsletter,
    fields: [
      {
        key: 'name', label: 'Name', type: 'text', maxLength: 100,
        placeholder: DEFAULT_NEWSLETTER_COPY.name,
        hint: 'Set small above the title of /blogging/subscribe.',
      },
      {
        key: 'heading', label: 'Form heading', type: 'text', maxLength: 100,
        placeholder: DEFAULT_NEWSLETTER_COPY.heading,
        hint: 'Over the form in a post and on /blogging.',
      },
      {
        key: 'thanks', label: 'Thank-you', type: 'textarea', maxLength: 500,
        placeholder: DEFAULT_NEWSLETTER_COPY.thanks,
        hint: 'In place of the form once a reader has confirmed their address and come back.',
      },
      {
        key: 'fine', label: 'Fine print', type: 'textarea', maxLength: 500,
        placeholder: DEFAULT_NEWSLETTER_COPY.fine,
        hint: 'Under the email field. {rss} becomes a link to the RSS feed.',
      },
      { key: 'updatedAt', label: 'Updated at', type: 'datetime', default: 'now', autoOnEdit: true },
    ],
  },

  [COLLECTIONS.profile]: {
    label: 'About',
    summary:
      'The extended profile — a single record with rkey "self" that backs /themself. Bluesky holds the short bio; this holds the long one, the photos, and how much of the Bluesky card to show above them.',
    rkeyMode: 'fixed',
    rkeyPlaceholder: 'self',
    rkeyDefault: 'self',
    typeFieldValue: COLLECTIONS.profile,
    fields: [
      {
        key: 'tagline', label: 'Tagline', type: 'text', maxLength: 280,
        hint: 'One line under the name. Also the /themself link preview description — and the page heading when the Bluesky name is hidden below.',
      },

      // --- What of the Bluesky card shows ---------------------------------
      // Three separate flags rather than one, because they hide three
      // different things: the picture, the name you are known by, and a
      // 256-character bio the long-form body usually outgrows first.
      {
        key: 'showAvatar', label: 'Show the Bluesky avatar', type: 'boolean', default: true,
      },
      {
        key: 'showIdentity', label: 'Show the Bluesky display name and handle', type: 'boolean',
        default: true,
        hint: 'Off promotes the tagline to the page heading, so the page still has one.',
      },
      {
        key: 'showBlueskyBio', label: 'Show the Bluesky bio', type: 'boolean', default: true,
        hint: 'The short description from your Bluesky profile. Turn it off once the body below says it better.',
      },

      // --- The page itself -------------------------------------------------
      {
        key: 'photos', label: 'Photos', type: 'photos',
        hint: 'Shown between the identity card and the body. Drop several at once; drag a new file onto a thumbnail to swap it.',
      },
      {
        key: 'photoLayout', label: 'Photo layout', type: 'select', default: 'two-up',
        // Kept in step with GALLERY_LAYOUTS in LeafletDocument.jsx by hand: this
        // module is imported by the node-environment tests (see surfaces.js), so
        // it must not pull in a JSX component to read the list.
        options: [
          { value: 'justified', label: 'Justified rows — each photo whole, rows ending flush' },
          { value: 'one-up', label: '1 across — a single tight column' },
          { value: 'two-up', label: '2 across (default)' },
          { value: 'three-up', label: '3 across' },
          { value: 'four-up', label: '4 across — small on a phone' },
          { value: 'filmstrip', label: 'Filmstrip — one row that scrolls sideways' },
          { value: 'standalone', label: 'Separate — full-width, stacked' },
        ],
      },
      {
        key: 'content', label: 'Body', type: 'blocks',
        hint: 'The long-form bio. Same editor as a blog post, so photos, headers and links can sit inline.',
      },
      {
        key: 'body', label: 'Body (Markdown — legacy)', type: 'markdown',
        // The preview tab honours this too, so it stacks one body, not two.
        supersededBy: 'content',
        hint: 'The original plain-markdown body. Only rendered when the block body above is empty; leave it blank once you have moved the text across.',
      },
      {
        key: 'links', label: 'Links', type: 'labelledLinks',
        hint: 'Labelled external links, shown under the identity card.',
      },
      ...COMMON_TIMESTAMPS,
    ],
    // This form used to write the markdown body to `bio` while the lexicon, the
    // /themself page and the OG builder all read `body` — so anything typed here
    // rendered nowhere. Fold a stranded `bio` into `body` on open and drop the
    // key on save, so an affected record repairs itself the first time it is
    // edited rather than needing a hand-written migration.
    migrate: (value) =>
      value?.bio && !value?.body ? { ...value, body: value.bio } : value,
    stripLegacyKeys: ['bio'],
  },

  [COLLECTIONS.heroPhrase]: {
    label: 'Hero phrases',
    summary:
      'Rotating phrases for the home hero sentence. "role" fills "dame is [a design engineer]"; "clause" fills "who [makes social software]".',
    rkeyMode: 'tid',
    typeFieldValue: COLLECTIONS.heroPhrase,
    fields: [
      {
        key: 'part',
        label: 'Part',
        type: 'select',
        required: true,
        default: 'role',
        options: [
          { value: 'role', label: 'Role — "a design engineer"' },
          { value: 'clause', label: 'Clause — "who makes…"' },
        ],
      },
      {
        key: 'text',
        label: 'Phrase',
        type: 'text',
        required: true,
        maxLength: 200,
        hint: 'Role: include the article, e.g. "an artist". Clause: start with "who…".',
      },
      { key: 'enabled', label: 'Enabled (shown in rotation)', type: 'boolean', default: true },
      { key: 'createdAt', label: 'Created at', type: 'datetime', default: 'now', required: true },
    ],
  },

  [COLLECTIONS.resumeJob]: {
    label: 'Resume · job',
    summary:
      'A canonical position in your work history. Owns the achievement bullets (highlights); resumes backlink here and pick which bullets to show.',
    rkeyMode: 'fixed',
    rkeyPlaceholder: 'ipfs-content-manager',
    typeFieldValue: COLLECTIONS.resumeJob,
    fields: [
      { key: 'organization', label: 'Organization', type: 'text', required: true },
      { key: 'organizationUrl', label: 'Organization URL', type: 'text' },
      { key: 'title', label: 'Title', type: 'text', required: true },
      {
        key: 'employmentType', label: 'Employment type', type: 'select',
        options: ['full-time', 'part-time', 'contract', 'freelance', 'self-employed', 'internship', 'volunteer'],
      },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'locationType', label: 'Location type', type: 'select', options: ['on-site', 'remote', 'hybrid'] },
      { key: 'startDate', label: 'Start date', type: 'text', placeholder: 'YYYY or YYYY-MM', required: true },
      { key: 'endDate', label: 'End date', type: 'text', placeholder: 'YYYY or YYYY-MM (blank if current)' },
      { key: 'current', label: 'Current role', type: 'boolean', default: false },
      { key: 'summary', label: 'Summary', type: 'textarea' },
      {
        key: 'highlights', label: 'Highlights', type: 'highlights',
        hint: 'Achievement bullets. Reorder with the arrows; each is referenced by resumes that tailor which bullets to show. Fork a bullet to keep alternate phrasings of the same point that individual resume versions can pick.',
      },
      { key: 'skills', label: 'Skills', type: 'tags' },
      {
        key: 'links', label: 'Work samples', type: 'links',
        hint: 'Portfolio pieces / links tied to this role — a /creating post (embedded with its cover) or any external URL. Resumes pick which to show under the job.',
      },
      ...COMMON_TIMESTAMPS,
    ],
  },

  [COLLECTIONS.resumeEducation]: {
    label: 'Resume · education',
    summary: 'A canonical education entry. Resumes backlink here, the same way they reference jobs.',
    rkeyMode: 'fixed',
    rkeyPlaceholder: 'private-university-ba',
    typeFieldValue: COLLECTIONS.resumeEducation,
    fields: [
      { key: 'institution', label: 'Institution', type: 'text', required: true },
      { key: 'institutionUrl', label: 'Institution URL', type: 'text' },
      { key: 'area', label: 'Area of study', type: 'text' },
      { key: 'studyType', label: 'Degree / credential', type: 'text' },
      { key: 'location', label: 'Location', type: 'text' },
      { key: 'startDate', label: 'Start date', type: 'text', placeholder: 'YYYY or YYYY-MM' },
      { key: 'endDate', label: 'End date', type: 'text', placeholder: 'YYYY or YYYY-MM' },
      { key: 'current', label: 'In progress', type: 'boolean', default: false },
      { key: 'summary', label: 'Summary', type: 'textarea' },
      {
        key: 'highlights', label: 'Highlights', type: 'highlights',
        hint: 'Optional honors / coursework bullets. Same shape as a job highlight.',
      },
      ...COMMON_TIMESTAMPS,
    ],
  },

  [COLLECTIONS.resume]: {
    label: 'Resume',
    summary:
      'A resume version. Owns no job facts — it backlinks to jobs/education and selects which highlights to show. Keep several for audience-tailored variants.',
    rkeyMode: 'fixed',
    rkeyPlaceholder: 'primary',
    typeFieldValue: COLLECTIONS.resume,
    fields: [
      { key: 'title', label: 'Title', type: 'text', required: true, placeholder: 'Primary résumé' },
      { key: 'slug', label: 'Slug', type: 'text', required: true, hint: 'Should match the record key; drives /available/<slug>.' },
      { key: 'headline', label: 'Headline', type: 'text' },
      { key: 'summary', label: 'Summary (Markdown)', type: 'markdown' },
      {
        key: 'visibility', label: 'Visibility', type: 'select', default: 'private',
        hint: 'Site display intent — not privacy. Every PDS record is public.',
        options: [
          { value: 'public', label: 'Public — listed + rendered' },
          { value: 'unlisted', label: 'Unlisted — reachable by URL, not indexed' },
          { value: 'private', label: 'Private — not rendered on the site' },
        ],
      },
      { key: 'featured', label: 'Featured (default at /available)', type: 'boolean', default: false },
      {
        key: 'entries', label: 'Experience (jobs)', type: 'recordRefs',
        refKey: 'job', refCollection: COLLECTIONS.resumeJob, overrides: true,
        hint: 'Pick jobs and order them with the arrows. Per job, choose which highlights show and which phrasing each uses. The tailoring workbench (Resume studio → Tailor) is the richer editor for this.',
      },
      {
        key: 'education', label: 'Education', type: 'recordRefs',
        refKey: 'education', refCollection: COLLECTIONS.resumeEducation,
        hint: 'Pick education records and order them with the arrows.',
      },
      {
        key: 'skills', label: 'Skill groups', type: 'skillGroups',
        hint: 'Grouped skills shown on this resume.',
      },
      {
        key: 'contact', label: 'Contact', type: 'contact',
        hint: 'Leave blank to fall back to the site profile.',
      },
      {
        key: 'services', label: 'Consulting & contract', type: 'services',
        hint: 'A small card under the header: a line, the areas you take work in, and a button that emails you. Leave the areas blank to show none. Not printed.',
      },
      ...COMMON_TIMESTAMPS,
    ],
  },

  [COLLECTIONS.experiment]: {
    label: 'Experimenting',
    summary:
      'Quick prototypes and concepts, posted on /experimenting to find out what people make of them. Visitors answer with is.dame.experiment.reaction records on their own PDSes, so the reactions never appear in this list; they are on each experiment’s own page.',
    rkeyMode: 'tid',
    typeFieldValue: COLLECTIONS.experiment,
    fields: [
      { key: 'title', label: 'Title', type: 'text', required: true, maxLength: 120 },
      {
        key: 'slug', label: 'Address (slug)', type: 'text', maxLength: 80,
        hint: 'Its page is /experimenting/<slug>. Blank = made from the title when you save. Change it any time: the reactions stay, and the record-key address keeps working, but links to the old slug stop.',
      },
      {
        key: 'pitch', label: 'Description', type: 'textarea', maxLength: 600,
        hint: 'A sentence or two about it. Shown at the top of its page and in the link preview when it’s shared. The write-up further down is for anything longer.',
      },
      {
        key: 'kind', label: 'Kind', type: 'category',
        placeholder: 'concept, prototype, sketch',
        suggestions: ['concept', 'prototype', 'sketch'],
        hint: 'How far along it is: an idea in words, something that can be tried, or a picture of one.',
      },
      {
        key: 'url', label: 'Link to try it', type: 'text', placeholder: 'https://…',
        hint: 'Where the prototype can be tried, if anywhere. Becomes the “Try it” button.',
      },
      {
        key: 'imageFrom', label: 'Picture', type: 'select', default: 'demo',
        options: [
          { value: 'demo', label: 'The demo’s share image' },
          { value: 'upload', label: 'A picture I upload' },
          { value: 'none', label: 'No picture' },
        ],
        hint: 'Shown on its card on /experimenting and at the top of its page. The demo’s share image is the og:image of the link above; a built-in demo ships its own. Blank = the upload if there is one, otherwise the demo’s.',
      },
      {
        key: 'image', label: 'Uploaded picture', type: 'image',
        hint: 'Used when Picture is set to upload: a screenshot, a sketch, a mock-up.',
      },
      { key: 'imageAlt', label: 'Picture alt text', type: 'textarea' },
      {
        key: 'ask', label: 'The ask', type: 'text', maxLength: 300,
        placeholder: 'What do you make of it?',
        hint: 'The question set above the reaction buttons. Blank = “What do you make of it?”',
      },
      {
        key: 'status', label: 'Status', type: 'select', default: 'open',
        options: [
          { value: 'open', label: 'Open: taking reactions' },
          { value: 'pursuing', label: 'Pursuing: being built for real' },
          { value: 'shelved', label: 'Shelved: put down' },
        ],
        hint: 'Reactions are only invited while it is open. The ones already left stay on the page.',
      },
      {
        key: 'draft', label: 'Draft — hidden from the public page (you still see it)',
        type: 'boolean',
      },
      { key: 'content', label: 'Write-up (optional)', type: 'blocks' },
      {
        key: 'hidden', label: 'Hidden reaction at-uris', type: 'json',
        hint: 'Reactions left out of the tally and the list. Prefer the hide button beside a reaction on the experiment’s own page.',
      },
      ...COMMON_TIMESTAMPS,
    ],
    // A blank slug is made from the title, once: after that it is the
    // address, and only changes when it is retyped. Whatever is typed is
    // folded into an address's alphabet ("Nesting, take 2" → nesting-take-2).
    derive: (record) => {
      const slug = cleanSlug(record.slug) || cleanSlug(record.title);
      return slug ? { ...record, slug } : record;
    },
  },

  [COLLECTIONS.arenaChannel]: {
    label: 'Curating',
    summary:
      'Publishes an Are.na channel as a gallery at /curating/<rkey>. The rkey is the site slug; arenaSlug points at the channel on are.na.',
    rkeyMode: 'fixed',
    rkeyFrom: 'arenaSlug',
    rkeyHint: 'The gallery’s address, /curating/<rkey>. Matches the channel’s slug until you type your own.',
    typeFieldValue: COLLECTIONS.arenaChannel,
    fields: [
      {
        key: 'arenaSlug', label: 'Are.na channel', type: 'arenaChannel', required: true,
        hint: 'Paste the channel’s link from are.na, or type its slug.',
      },
      { key: 'title', label: 'Title override', type: 'text', hint: 'Blank = channel title from are.na.' },
      { key: 'description', label: 'Description override', type: 'textarea', hint: 'Blank = channel description from are.na.' },
      {
        key: 'coverBlockId', label: 'Cover image', type: 'arenaCover',
        hint: 'Pick which image fronts this gallery on /curating. Blank = the first image in the channel, whatever the block order below.',
      },
      {
        key: 'blockOrder', label: 'Block order', type: 'select', default: DEFAULT_BLOCK_ORDER,
        options: BLOCK_ORDERS,
        hint: 'How the blocks lay out on the gallery page. Newest/oldest go by when a block was added to the channel, not by where it sits on are.na.',
      },
      {
        key: 'pinnedBlockIds', label: 'Pinned blocks', type: 'arenaPins',
        hint: 'These lead the gallery in the order you pin them, whatever the block order is set to.',
      },
      { key: 'order', label: 'Order', type: 'number', default: 0, hint: 'Lower numbers sort first on /curating.' },
      { key: 'enabled', label: 'Enabled (shown on the site)', type: 'boolean', default: true },
      ...COMMON_TIMESTAMPS,
    ],
  },

  [COLLECTIONS.ratioedCopy]: {
    label: 'Ratioed page words',
    summary:
      'The captions on a Ratioed piece’s page, kept as a record so they can be rewritten without a deploy. A singleton at "self", and every field is optional: an empty one is the site’s own sentence, not an empty caption. Edited in the Ratioed studio, which shows each field with what it is for; this generic editor is the way in if the studio is not.',
    rkeyMode: 'fixed',
    rkeyPlaceholder: 'self',
    rkeyDefault: 'self',
    typeFieldValue: COLLECTIONS.ratioedCopy,
    fields: [
      { key: 'liveLede', label: 'Live: opening', type: 'textarea', hint: '{take} becomes the take number.' },
      { key: 'deckAlive', label: 'Deck: nobody has liked it', type: 'textarea' },
      { key: 'deckLiked', label: 'Deck: it has been liked', type: 'textarea' },
      { key: 'deckWithdrawn', label: 'Deck: the like was taken back', type: 'textarea' },
      { key: 'replay', label: 'Sealed: replay', type: 'textarea' },
      { key: 'witnessed', label: 'Sealed: the dashboard as it ran', type: 'textarea' },
      { key: 'roster', label: 'Sealed: who was there', type: 'textarea' },
      { key: 'hidden', label: 'Sealed: hidden replies', type: 'textarea' },
      { key: 'log', label: 'Sealed: the log', type: 'textarea' },
      { key: 'reach', label: 'Sealed: reach', type: 'textarea' },
      { key: 'updatedAt', label: 'Updated at', type: 'datetime', default: 'now' },
    ],
  },

  [COLLECTIONS.ratioedPiece]: {
    label: 'Ratioed pieces',
    summary:
      'One measurement per piece of the Ratioed art project. The record key is the subject post’s record key, mirroring how a threadgate keys off its post. Use the Ratioed panel to publish or re-measure the whole set at once.',
    rkeyMode: 'fixed',
    rkeyPlaceholder: '3lrqlgyvftk27',
    typeFieldValue: COLLECTIONS.ratioedPiece,
    fields: [
      { key: 'take', label: 'Take', type: 'number', required: true },
      {
        key: 'subject', label: 'Subject post', type: 'text', required: true,
        placeholder: 'at://did:plc:…/app.bsky.feed.post/3lrqlgyvftk27',
        hint: 'The post that IS the piece. Constellation indexes this, so the record becomes a backlink on the artwork.',
      },
      {
        key: 'postedAt', label: 'Posted at', type: 'datetime', required: true,
        hint: 'Decoded from the post’s record key TID, not its client-set createdAt.',
      },
      {
        // Not required, here or in the lexicon: a piece that is still up has no
        // seal to record, and its record carries take, subject and postedAt
        // alone. Marking these three required closed the raw-record editor —
        // the documented route to a live piece's record — for exactly the
        // pieces most likely to need it, in both form and JSON mode.
        key: 'sealedAt', label: 'Sealed at', type: 'datetime',
        hint: 'createdAt of the threadgate that closed replies — the real moment the piece ended. Absent while a piece is still up.',
      },
      { key: 'lifespanMs', label: 'Lifespan (ms)', type: 'number' },
      { key: 'announceLagMs', label: 'Announcement lag (ms)', type: 'number' },
      {
        key: 'breaker', label: 'Breaker', type: 'json',
        hint: '{ handle, currentHandle?, did?, likeSurvives, reactionMs?, reactionRecovered? }. A deleted like still carries a reactionMs when something timed it — the witnessed log, or a replay — and reactionRecovered is what says so.',
      },
      { key: 'preSeal', label: 'While alive', type: 'json', hint: '{ likes, reposts, quotes, threadPosts, participants }' },
      { key: 'postSeal', label: 'After the seal', type: 'json', hint: 'Same shape. Only true as of measuredAt.' },
      { key: 'statedTally', label: 'Stated tally', type: 'text', hint: 'What you counted in the announcement reply.' },
      {
        // Declared in the lexicon, normalized, and rendered twice — and until
        // now written by nothing at all, because this was the only route to it
        // and the record it belongs on could not be opened.
        key: 'lede', label: 'Opening paragraph', type: 'textarea',
        hint: 'Your own words to open this piece’s page. Left empty, the page writes its own from the figures — which is always true and never says anything the numbers don’t.',
      },
      { key: 'measuredAt', label: 'Measured at', type: 'datetime', default: 'now' },
      { key: 'source', label: 'Source', type: 'text', default: 'constellation.microcosm.blue' },
    ],
  },

  'app.bsky.feed.post': {
    label: 'Posting',
    summary: 'Plain text posts. Embeds are out of scope for the templated editor — use raw JSON.',
    rkeyMode: 'tid',
    typeFieldValue: 'app.bsky.feed.post',
    fields: [
      { key: 'text', label: 'Text', type: 'textarea', required: true, maxLength: 300 },
      { key: 'langs', label: 'Languages', type: 'tags', default: ['en'], hint: 'BCP-47 codes' },
      { key: 'createdAt', label: 'Created at', type: 'datetime', default: 'now', required: true },
    ],
  },

  [GUESTBOOK_NSID]: {
    label: 'Guestbook (the book)',
    summary:
      'The book record visitors sign (rkey "self") — its at-uri is what every signature backlinks to. `hidden` is the moderation list; usually managed from the Guestbook panel or edit mode on /welcoming rather than here.',
    rkeyMode: 'fixed',
    rkeyPlaceholder: 'self',
    rkeyDefault: 'self',
    typeFieldValue: GUESTBOOK_NSID,
    fields: [
      { key: 'title', label: 'Title', type: 'text', required: true, placeholder: 'the dame.is guestbook' },
      { key: 'description', label: 'Description', type: 'textarea', hint: 'What signing means, shown to would-be signers.' },
      { key: 'url', label: 'URL', type: 'text', placeholder: 'https://dame.is/guestbook' },
      {
        key: 'hidden', label: 'Hidden entry at-uris', type: 'json',
        hint: 'Array of entry at-uris tucked out of public display. Prefer the hide/unhide buttons on /admin?view=guestbook.',
      },
      ...COMMON_TIMESTAMPS,
    ],
  },
};

export function lexiconFor(collection) {
  return LEXICONS[collection] || null;
}

export function knownCollections() {
  return Object.keys(LEXICONS);
}

/**
 * Build a fresh form-shaped object for a new record using the lexicon's
 * field defaults. `$type` and any required default values are filled in.
 */
export function blankRecordFor(collection) {
  const lex = lexiconFor(collection);
  const out = {};
  if (lex?.typeFieldValue) out.$type = lex.typeFieldValue;
  if (!lex) return out;
  const nowIso = new Date().toISOString();
  for (const f of lex.fields) {
    if (f.default === 'now') {
      out[f.key] = nowIso;
    } else if (f.default !== undefined) {
      out[f.key] = f.default;
    } else if (f.type === 'blocks') {
      out[f.key] = emptyLeafletContent();
    }
  }
  return out;
}

/**
 * Empty pub.leaflet.content shell with a single blank text block so the
 * blocks editor has something to render on mount.
 */
export function emptyLeafletContent() {
  return {
    $type: 'pub.leaflet.content',
    pages: [
      {
        $type: 'pub.leaflet.pages.linearDocument',
        blocks: [
          {
            $type: 'pub.leaflet.pages.linearDocument#block',
            block: { $type: 'pub.leaflet.blocks.text', plaintext: '', facets: [] },
          },
        ],
      },
    ],
  };
}

/**
 * Does a `blocks` body carry anything an author actually typed?
 *
 * `emptyLeafletContent` above seeds a `blocks` field with ONE empty text block
 * so the editor has something to render on mount, and that shell survives a
 * save — so "the field is present" and "the body says something" are different
 * questions, and every caller that treats a block body as optional has to ask
 * the second one. /themself uses it to decide whether the block body wins over
 * the legacy markdown one; the record editor's preview asks it for the same
 * precedence, so the preview shows the one body the site will render.
 *
 * @param {object|null|undefined} content  A pub.leaflet.content value.
 * @returns {boolean}
 */
export function hasLeafletContent(content) {
  for (const page of content?.pages || []) {
    for (const wrap of page?.blocks || []) {
      const block = wrap?.block;
      if (!block) continue;
      // A text block is empty until it has text; every other block type is
      // itself the content (an image with no alt is still an image).
      if (block.$type !== 'pub.leaflet.blocks.text') return true;
      if ((block.plaintext || '').trim()) return true;
    }
  }
  return false;
}

function wrapBlock(block) {
  return { $type: 'pub.leaflet.pages.linearDocument#block', block };
}

/**
 * Migrate a legacy is.dame.creating.work record into the new shape:
 *   - `kind` → `category`
 *   - markdown `body` → single text block
 *   - each image `media[]` → image block with legacy `url` (no blob ref)
 *   - each `links[]` → website block
 * Returns the value untouched if it already has `content`.
 */
export function migrateLegacyCreating(v) {
  if (!v || v.content) return v;
  const blocks = [];
  if (typeof v.body === 'string' && v.body.length > 0) {
    blocks.push(wrapBlock({ $type: 'pub.leaflet.blocks.text', plaintext: v.body, facets: [] }));
  }
  for (const m of v.media || []) {
    if (m?.kind === 'image' && m.url) {
      blocks.push(wrapBlock({ $type: 'pub.leaflet.blocks.image', url: m.url, alt: m.alt || '' }));
    }
  }
  for (const l of v.links || []) {
    if (!l?.url) continue;
    blocks.push(wrapBlock({
      $type: 'pub.leaflet.blocks.website',
      src: l.url,
      title: l.label || l.url,
    }));
  }
  if (blocks.length === 0) {
    blocks.push(wrapBlock({ $type: 'pub.leaflet.blocks.text', plaintext: '', facets: [] }));
  }
  const next = {
    ...v,
    category: v.category || v.kind || '',
    content: {
      $type: 'pub.leaflet.content',
      pages: [{ $type: 'pub.leaflet.pages.linearDocument', blocks }],
    },
  };
  // Strip legacy fields so the form doesn't think they're still in scope.
  delete next.kind;
  delete next.body;
  delete next.bodyFormat;
  delete next.media;
  delete next.links;
  return next;
}
