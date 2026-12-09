// Regenerates the generated parts of this otherwise hand-written site:
//   - the schema.org JSON-LD blocks in books.html and publications.html
//     (between the JSONLD:BEGIN / JSONLD:END markers), each built from the
//     <ol class="pubs"> list in that same file, so the structured data never
//     drifts from the page;
//   - sitemap.xml, with <lastmod> taken from each page's last commit.
//
// Run after editing any page:  node tools/jsonld.mjs
// No dependencies.

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://fernandgobet.com';
const PERSON_ID = `${ORIGIN}/#person`;
const PAGE = `${ORIGIN}/publications.html`;
const BOOKS_PAGE = `${ORIGIN}/books.html`;

const read = (name) => readFileSync(join(root, name), 'utf8');

const decode = (s) =>
  s
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();

// "Sala, G., Aksayli, N. D., & Gobet, F." -> ["G. Sala", "N. D. Aksayli", "F. Gobet"]
function parseAuthors(raw) {
  const text = decode(raw).replace(/\(Eds?\.\)/, '').replace(/,?\s*et al\.?/, '');
  const out = [];
  const re = /([^,&]+),\s*((?:\p{Lu}\.(?:-\p{Lu}\.)?\s*)+)/gu;
  for (const m of text.matchAll(re)) out.push({ family: m[1].trim(), initials: m[2].trim() });
  return out.map(({ family, initials }) =>
    family === 'Gobet'
      ? { '@type': 'Person', '@id': PERSON_ID, name: 'Fernand Gobet' }
      : { '@type': 'Person', name: `${initials} ${family}` }
  );
}

// The <ol class="pubs"> under the given <h2>, or the page's first one if no heading is given.
function listItems(file, heading) {
  const prefix = heading ? `<h2>${heading}</h2>\\s*` : '';
  const m = read(file).match(new RegExp(`${prefix}<ol class="pubs[^"]*">([\\s\\S]*?)</ol>`));
  if (!m) throw new Error(`jsonld: publication list not found in ${file}`);
  return [...m[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => x[1]);
}

const stripDot = (s) => s.replace(/\.$/, '');

const books = listItems('books.html').map((li) => {
  const m = li.match(/^(.*?)\((\d{4})\)\.\s*<cite>(.*?)<\/cite>\s*(.*)$/s);
  if (!m) throw new Error(`jsonld: cannot parse book entry: ${decode(li)}`);
  const [, authors, year, title, publisher] = m;
  const people = parseAuthors(authors);
  const edited = /\(Eds?\.\)/.test(authors);
  const cover = li.match(/<img src="([^"]+)"/)?.[1];
  return {
    '@type': 'Book',
    name: stripDot(decode(title)),
    [edited ? 'editor' : 'author']: people,
    datePublished: year,
    publisher: { '@type': 'Organization', name: stripDot(decode(publisher)) },
    image: cover ? `${ORIGIN}/${cover}` : undefined,
  };
});

// Every entry on the publications page, across all its topic lists, in page order.
const articleItems = [...read('publications.html').matchAll(/<ol class="pubs">([\s\S]*?)<\/ol>/g)].flatMap((ol) =>
  [...ol[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => x[1])
);
if (!articleItems.length) throw new Error('jsonld: no publication lists found in publications.html');

const articles = articleItems.map((li) => {
  const m = li.match(/^(.*?)\((\d{4})\)\.\s*(.*?)\s*<i>(.*?)<\/i>(.*)$/s);
  if (!m) throw new Error(`jsonld: cannot parse article entry: ${decode(li)}`);
  const [, authors, year, title, container, rest] = m;
  const url = rest.match(/<a href="([^"]+)"/)?.[1]?.replace(/&amp;/g, '&');
  const doi = url?.match(/^https:\/\/doi\.org\/(.+)$/)?.[1];
  const arxiv = url?.match(/^https:\/\/arxiv\.org\/abs\/(.+)$/)?.[1];
  return {
    '@type': 'ScholarlyArticle',
    name: stripDot(decode(title)),
    author: parseAuthors(authors),
    datePublished: year,
    // Journals are Periodicals; preprints, workshops and book chapters are not.
    isPartOf: {
      '@type': doi && !/^In /.test(decode(container)) ? 'Periodical' : 'CreativeWork',
      name: decode(container).replace(/^In /, ''),
    },
    url,
    identifier: doi
      ? { '@type': 'PropertyValue', propertyID: 'DOI', value: doi }
      : arxiv
        ? { '@type': 'PropertyValue', propertyID: 'arXiv', value: arxiv }
        : undefined,
  };
});

for (const item of [...books, ...articles]) {
  const people = item.author ?? item.editor;
  if (!people.length || !item.name) throw new Error(`jsonld: incomplete entry: ${JSON.stringify(item)}`);
}

const person = { '@type': 'Person', '@id': PERSON_ID, name: 'Fernand Gobet', url: `${ORIGIN}/` };

// One CollectionPage holding one ItemList.
const collection = (page, pageName, id, listName, items) => ({
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'CollectionPage',
      '@id': page,
      url: page,
      name: pageName,
      inLanguage: 'en',
      about: person,
      hasPart: [{ '@id': `${page}#${id}` }],
    },
    {
      '@type': 'ItemList',
      '@id': `${page}#${id}`,
      name: listName,
      numberOfItems: items.length,
      itemListElement: items.map((item, i) => ({ '@type': 'ListItem', position: i + 1, item })),
    },
  ],
});

const BLOCK_RE = /(<!-- JSONLD:BEGIN[^>]*-->)[\s\S]*?(<!-- JSONLD:END -->)/;
function writeBlock(name, ld) {
  const html = read(name);
  if (!BLOCK_RE.test(html)) throw new Error(`jsonld: JSONLD:BEGIN/END markers not found in ${name}`);
  // <-escape so the payload can never close the script tag early.
  const payload = JSON.stringify(ld).replace(/</g, '\\u003c');
  const next = html.replace(
    BLOCK_RE,
    (_, begin, end) => `${begin}\n<script type="application/ld+json">${payload}</script>\n${end}`
  );
  if (next !== html) writeFileSync(join(root, name), next);
}

writeBlock('books.html', collection(BOOKS_PAGE, 'Books — Fernand Gobet', 'books', 'Books by Fernand Gobet', books));
writeBlock(
  'publications.html',
  collection(PAGE, 'Publications — Fernand Gobet', 'articles', 'Selected articles by Fernand Gobet', articles)
);
console.log(`jsonld: ${books.length} books -> books.html, ${articles.length} articles -> publications.html`);

// sitemap.xml — lastmod is the page's last commit date (today if it has
// uncommitted changes or git is unavailable).
const today = new Date().toISOString().slice(0, 10);
function lastmod(path) {
  const git = (args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    if (git(['status', '--porcelain', '--', path])) return today;
    return git(['log', '-1', '--format=%cs', '--', path]) || today;
  } catch {
    return today;
  }
}
const pages = [
  { loc: `${ORIGIN}/`, path: 'index.html' },
  { loc: `${ORIGIN}/about.html`, path: 'about.html' },
  { loc: BOOKS_PAGE, path: 'books.html' },
  { loc: PAGE, path: 'publications.html' },
];
const sitemap = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ...pages.map((p) => `  <url>\n    <loc>${p.loc}</loc>\n    <lastmod>${lastmod(p.path)}</lastmod>\n  </url>`),
  '</urlset>',
  '',
].join('\n');
writeFileSync(join(root, 'sitemap.xml'), sitemap);
console.log('jsonld: wrote sitemap.xml');
