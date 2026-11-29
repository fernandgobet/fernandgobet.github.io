// Regenerates the generated parts of this otherwise hand-written site:
//   - the schema.org JSON-LD block in publications.html (between the
//     JSONLD:BEGIN / JSONLD:END markers), built from the two <ol class="pubs">
//     lists in that same file, so the structured data never drifts from the page;
//   - sitemap.xml, with <lastmod> taken from each page's last commit.
//
// Run after editing publications.html or index.html:  node tools/jsonld.mjs
// No dependencies.

import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = 'https://fernandgobet.com';
const PERSON_ID = `${ORIGIN}/#person`;
const PAGE = `${ORIGIN}/publications.html`;

const file = join(root, 'publications.html');
const html = readFileSync(file, 'utf8');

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

function listItems(heading) {
  const m = html.match(new RegExp(`<h2>${heading}</h2>\\s*<ol class="pubs">([\\s\\S]*?)</ol>`));
  if (!m) throw new Error(`jsonld: list under <h2>${heading}</h2> not found`);
  return [...m[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((x) => x[1]);
}

const stripDot = (s) => s.replace(/\.$/, '');

const books = listItems('Books').map((li) => {
  const m = li.match(/^(.*?)\((\d{4})\)\.\s*<cite>(.*?)<\/cite>\s*(.*)$/s);
  if (!m) throw new Error(`jsonld: cannot parse book entry: ${decode(li)}`);
  const [, authors, year, title, publisher] = m;
  const people = parseAuthors(authors);
  const edited = /\(Eds?\.\)/.test(authors);
  return {
    '@type': 'Book',
    name: stripDot(decode(title)),
    [edited ? 'editor' : 'author']: people,
    datePublished: year,
    publisher: { '@type': 'Organization', name: stripDot(decode(publisher)) },
  };
});

const articles = listItems('Selected Articles').map((li) => {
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

const itemList = (id, name, items) => ({
  '@type': 'ItemList',
  '@id': `${PAGE}#${id}`,
  name,
  numberOfItems: items.length,
  itemListElement: items.map((item, i) => ({ '@type': 'ListItem', position: i + 1, item })),
});

const ld = {
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'CollectionPage',
      '@id': PAGE,
      url: PAGE,
      name: 'Publications — Fernand Gobet',
      inLanguage: 'en',
      about: { '@type': 'Person', '@id': PERSON_ID, name: 'Fernand Gobet', url: `${ORIGIN}/` },
      hasPart: [{ '@id': `${PAGE}#books` }, { '@id': `${PAGE}#articles` }],
    },
    itemList('books', 'Books by Fernand Gobet', books),
    itemList('articles', 'Selected articles by Fernand Gobet', articles),
  ],
};

const BLOCK_RE = /(<!-- JSONLD:BEGIN[^>]*-->)[\s\S]*?(<!-- JSONLD:END -->)/;
if (!BLOCK_RE.test(html)) throw new Error('jsonld: JSONLD:BEGIN/END markers not found');
// <-escape so the payload can never close the script tag early.
const payload = JSON.stringify(ld).replace(/</g, '\\u003c');
const next = html.replace(
  BLOCK_RE,
  (_, begin, end) => `${begin}\n<script type="application/ld+json">${payload}</script>\n${end}`
);
if (next !== html) writeFileSync(file, next);
console.log(`jsonld: ${books.length} books, ${articles.length} articles -> publications.html`);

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
