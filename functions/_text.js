// Editable website text. The HTML files are never changed: the pieces of visible text are
// found in the page source, and the admin's saved wording is put in their place on the way out.
// A saved edit is tied to the original wording, so if a file is edited later the old edit is
// simply ignored instead of landing in the wrong place.

export const PAGES = {
  '/': 'Home', '/about': 'About Us', '/services': 'Services', '/our-work': 'Our Work',
  '/contact': 'Contact', '/thank-you': 'Thank you page', '/404': 'Page not found',
};

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
// Never editable: code, graphics, the main menu and the quote form.
const LOCKED_TAGS = new Set(['head', 'script', 'style', 'svg', 'nav', 'form', 'select', 'textarea', 'noscript', 'video']);
const TOKEN = /<!--[\s\S]*?-->|<![^>]*>|<\/?[a-zA-Z](?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+|</g;
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', copy: '©', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', hellip: '…' };

export const escapeHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const decode = s => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return NAMED[e] ?? m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1);
  return n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
const attr = (tag, name) => { const m = tag.match(new RegExp('\\s' + name + '(?:\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+)))?(?=[\\s/>])', 'i')); return m ? (m[1] ?? m[2] ?? m[3] ?? '') : null; };

function locks(name, tag) {
  if (LOCKED_TAGS.has(name)) return true;
  if (attr(tag, 'data-year') !== null) return true;
  const cls = (attr(tag, 'class') || '').split(/\s+/);
  if (cls.includes('skip') || cls.includes('crumbs')) return true;
  // contact details stay locked so the call, email and map links keep working
  return name === 'a' && /^(tel:|mailto:|https:\/\/www\.google\.com\/maps)/i.test(attr(tag, 'href') || '');
}
function regionOf(name, tag) {
  const cls = (attr(tag, 'class') || '').split(/\s+/);
  if (name === 'footer') return 'Footer';
  if (name === 'header') return 'Header';
  return cls.includes('topbar') ? 'Top bar' : null;
}

// Returns every editable piece of text: where it is, and a stable key for it.
export function scan(html) {
  const fields = [], stack = [], seen = {}, sections = [];
  let section = null, m, skipTo = 0;
  TOKEN.lastIndex = 0;
  const re = new RegExp(TOKEN.source, 'g');
  while ((m = re.exec(html))) {
    const t = m[0], at = m.index;
    if (at < skipTo) continue;
    if (t[0] === '<' && t.length > 1) {
      if (t[1] === '!') continue;
      const closing = t[1] === '/';
      const name = t.slice(closing ? 2 : 1).match(/^[a-zA-Z0-9-]+/)[0].toLowerCase();
      if (closing) {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].name !== name) continue;
          for (const f of stack[i].fields) f.after = at + t.length;
          stack[i].closeStart = at;
          stack[i].end = at + t.length;
          if (section && stack[i].section === section) section = null;
          stack.length = i;
          break;
        }
        continue;
      }
      if (name === 'script' || name === 'style') {
        const end = html.toLowerCase().indexOf('</' + name, at + t.length);
        skipTo = end < 0 ? html.length : end;
        re.lastIndex = skipTo;
      }
      if (VOID.has(name) || t.endsWith('/>')) continue;
      const parent = stack[stack.length - 1];
      const cls = (attr(t, 'class') || '').split(/\s+/);
      // rows made of boxes (like the contact details) and the main sections holding the form or gallery cannot be hidden
      if (name === 'div') for (const n of stack) if (n.name === 'li') n.boxed = true;
      if (section && (name === 'form' || (cls.includes('gallery') && !cls.includes('preview')))) section.keep = true;
      const node = {
        name, fields: [], start: at, ticks: name === 'ul' && cls.includes('ticks'),
        locked: !!(parent && parent.locked) || locks(name, t),
        region: (parent && parent.region) || regionOf(name, t),
      };
      if (name === 'section' && !section) {
        section = node.section = { title: '', cls: attr(t, 'class') || '', node };
        sections.push(section);
      }
      stack.push(node);
      continue;
    }
    const top = stack[stack.length - 1];
    if (!top || top.locked) continue;
    const raw = t.trim();
    if (!raw) continue;
    const text = decode(raw);
    if (!/[\p{L}\p{N}]/u.test(text)) continue;
    const shared = !!top.region;
    const base = (shared ? 's' : 'p') + hash(raw);
    seen[base] = (seen[base] ?? -1) + 1;
    const start = at + t.indexOf(raw);
    const field = { key: base + '-' + seen[base], text, start, end: start + raw.length, tag: top.name, shared, region: top.region, section, after: null, hide: null, list: null };
    fields.push(field);
    if (section && !section.first) section.first = raw;
    // what "Hide" removes: the whole question, or the paragraph, heading or list row
    const question = stack.find(n => n.name === 'details');
    field.hideNode = question ? (stack.some(n => n.name === 'summary') ? question : null)
      : [...stack].reverse().find(n => /^(p|h1|h2|h3|h4|li)$/.test(n.name)) || null;
    field.listNode = stack.find(n => n.ticks) || null;
    // new paragraphs can be placed after a paragraph or a heading
    const block = [...stack].reverse().find(n => /^(p|h1|h2|h3)$/.test(n.name));
    if (block && !shared) block.fields.push(field);
    if (section && !section.title && stack.some(n => n.name === 'h1' || n.name === 'h2')) section.title = text;
  }
  sections.forEach((s, i) => { if (!s.title) s.title = /stats/.test(s.cls) ? 'Numbers' : 'Section ' + (i + 1); });
  // only one "add" box per paragraph or heading: on its last piece of text
  const last = new Map();
  for (const f of fields) if (f.after !== null) last.set(f.after, f);
  for (const f of fields) if (f.after !== null && last.get(f.after) !== f) f.after = null;
  // one "Hide" per element (on its first text), one "Add item" per tick list (on its last text)
  const hidden = new Set(), lists = new Map();
  for (const f of fields) {
    const n = f.hideNode;
    if (n && n.end && !n.boxed && !hidden.has(n)) { hidden.add(n); f.hide = [n.start, n.end]; }
    if (f.listNode && f.listNode.end) {
      const l = lists.get(f.listNode);
      if (l) l.last = f; else lists.set(f.listNode, { first: f, last: f });
    }
  }
  for (const [node, l] of lists) l.last.list = { key: 'u' + l.first.key, at: node.closeStart };
  const used = {};
  for (const s of sections) {
    if (!s.first || !s.node.end) continue;
    const base = 'x' + hash(s.cls + '|' + s.first);
    used[base] = (used[base] ?? -1) + 1;
    s.key = base + '-' + used[base];
    s.range = [s.node.start, s.node.end];
  }
  return fields;
}

const paragraphs = s => String(s).split(/\n\s*\n/).map(x => x.trim()).filter(Boolean)
  .map(x => '\n<p>' + escapeHtml(x).replace(/\n/g, '<br>') + '</p>').join('');

const listItems = s => String(s).split('\n').map(x => x.trim()).filter(Boolean).map(x => '<li>' + escapeHtml(x) + '</li>').join('');

// page and shared are { edit: {key: text}, add: {key: text}, items: {listKey: text}, hide: [key], hideSections: [key] }
export function applyText(html, page, shared) {
  const changes = [], removed = new Map();
  for (const f of scan(html)) {
    const store = f.shared ? shared : page;
    if (!store) continue;
    const value = store.edit && store.edit[f.key];
    if (value) changes.push([f.start, f.end, escapeHtml(value)]);
    const extra = f.after !== null && store.add && store.add[f.key];
    if (extra) changes.push([f.after, f.after, paragraphs(extra)]);
    const more = f.list && store.items && store.items[f.list.key];
    if (more) changes.push([f.list.at, f.list.at, listItems(more)]);
    if (f.hide && store.hide && store.hide.includes(f.key)) removed.set(f.hide[0], f.hide);
    const s = f.section;
    if (!f.shared && s && s.key && !s.keep && store.hideSections && store.hideSections.includes(s.key)) removed.set(s.range[0], s.range);
  }
  // drop hidden blocks, together with any change that falls inside them
  const cuts = [...removed.values()].filter(([a, b]) => ![...removed.values()].some(([c, d]) => c < a && d >= b));
  const inside = ([a]) => cuts.some(([c, d]) => a > c && a < d);
  const all = [...changes.filter(x => !inside(x)), ...cuts.map(([a, b]) => [a, b, ''])];
  all.sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  for (const [start, end, value] of all) html = html.slice(0, start) + value + html.slice(end);
  return html;
}
