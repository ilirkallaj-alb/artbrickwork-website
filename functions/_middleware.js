// Art Brickwork – small admin for the "Our Work" gallery (Cloudflare Pages Functions, free plan).
// Storage: one KV namespace bound as MEDIA (no R2, no paid services).
//   admin          {email, hash}                 the single admin account (password hash, PBKDF2-SHA256)
//   setup          sha256(setup token)           one-time setup link, deleted after use
//   sess:<sha256>  "1" (TTL 30 days)             login sessions
//   items          [{id,type,cat,title,w,h,mime,size,at}]  uploaded photos/videos, newest first
//   hidden         ["/assets/img/proj-01.jpg"]   original gallery photos hidden by the admin
//   f:<id>, f:<id>-sm                             file bytes
//   text:<page>, text:shared  {edit:{key:text}, add:{key:text}}  wording changed by the admin
//   logo           <id>                          replacement logo (absent = original logo)
// With no saved text or logo, pages are served as before.

import { PAGES, scan, applyText } from './_text.js';

const CATS = { ext: 'Extensions', new: 'New Build', wall: 'Walls', garden: 'Garden & Patios' };
const MAX_IMAGE = 8 * 1024 * 1024, MAX_VIDEO = 24 * 1024 * 1024, ITER = 100000;
const enc = new TextEncoder();

export async function onRequest(ctx) {
  const url = new URL(ctx.request.url);
  const p = url.pathname;
  try {
    if (p === '/admin' || p === '/admin/') return adminPage();
    if (p.startsWith('/api/admin/')) return await api(ctx, url);
    if (p.startsWith('/media/')) return await media(ctx, p.slice(7));
    if (p === '/our-work' || p === '/our-work/' || p === '/our-work.html') return await brand(ctx, await gallery(ctx, await withText(ctx, await ctx.next(), p)), p);
  } catch (e) {
    if (e instanceof Response) return e;
    console.error(e);
    return json({ error: 'server_error' }, 500);
  }
  return brand(ctx, await withText(ctx, await ctx.next(), p), p);
}

const isHtml = res => (res.headers.get('content-type') || '').includes('text/html');
function pageOf(p, status) {
  if (status === 404) return '/404';
  const x = p.replace(/\.html$/, '').replace(/\/index$/, '/').replace(/(.)\/$/, '$1');
  return x || '/';
}

// Puts the admin's saved wording into the page. If anything goes wrong the original page is served.
async function withText(ctx, res, p) {
  if (!ctx.env.MEDIA || ctx.request.method !== 'GET' || (res.status !== 200 && res.status !== 404) || !isHtml(res)) return res;
  let page, shared;
  try {
    const key = pageOf(p, res.status);
    [page, shared] = await Promise.all([PAGES[key] ? kvJson(ctx.env, 'text:' + key, null) : null, kvJson(ctx.env, 'text:shared', null)]);
  } catch (e) { console.error(e); return res; }
  if (!page && !shared) return res;
  let html = await res.text();
  try { html = applyText(html, page, shared); } catch (e) { console.error(e); }
  const h = new Headers(res.headers);
  h.delete('content-length'); h.delete('etag');
  h.set('cache-control', 'public, max-age=0, must-revalidate');
  return new Response(html, { status: res.status, headers: h });
}

// New logo in the header/footer and the new homepage photo, applied to every HTML page.
// (New file names so browsers that cached the old photo still get the new one.)
async function brand(ctx, res, p) {
  if (!isHtml(res)) return res;
  let logo = null;
  try { if (ctx.env.MEDIA) logo = await ctx.env.MEDIA.get('logo'); } catch (e) { console.error(e); }
  const custom = logo && /^[0-9a-f-]{36}$/.test(logo);
  const img = `<img class="logo-mark" src="${custom ? '/media/' + logo : '/assets/img/logo-badge.png'}" alt="" width="52" height="52" style="width:52px;height:52px;border-radius:10px${custom ? ';object-fit:contain' : ''}">`;
  let rw = new HTMLRewriter().on('svg.logo-mark', {
    element(el) { el.replace(img, { html: true }); },
  });
  if (p === '/' || p === '/index.html') {
    rw = rw.on('section.hero img.bg', {
      element(el) {
        el.setAttribute('src', '/assets/img/hero-home.jpg');
        el.setAttribute('srcset', '/assets/img/hero-home-sm.jpg 900w, /assets/img/hero-home.jpg 1600w');
        el.setAttribute('width', '1600'); el.setAttribute('height', '1200');
        el.setAttribute('alt', 'Red brick driveway walls and piers built by Art Brickwork Ltd');
      },
    });
  }
  return rw.transform(res);
}

/* ---------------------------------------------------------------- helpers */
const json = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...h } });
const fail = (s, error) => { throw json({ error }, s); };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
const sha = async s => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const rnd = n => hex(crypto.getRandomValues(new Uint8Array(n)));
function eq(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0; }
async function pbkdf2(pw, salt, iter = ITER) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: iter }, key, 256));
}
async function hashPw(pw) { const salt = rnd(16); return `pbkdf2$${ITER}$${salt}$${await pbkdf2(pw, salt)}`; }
async function checkPw(pw, stored) {
  const [, iter, salt, h] = String(stored || 'pbkdf2$100000$00$00').split('$');
  return eq(await pbkdf2(pw, salt, +iter || ITER), h);
}
const kvJson = async (env, k, d) => { const v = await env.MEDIA.get(k, 'json'); return v ?? d; };
function cookie(req, name) { const m = (req.headers.get('cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]+)')); return m ? m[1] : null; }

/* ---------------------------------------------------------------- API */
async function api(ctx, url) {
  const { request: req, env } = ctx;
  if (!env.MEDIA) fail(503, 'storage_not_connected');
  const path = url.pathname.slice('/api/admin'.length);
  const m = req.method;
  if (m !== 'GET') {
    // CSRF: custom header + same origin
    if (req.headers.get('x-abw') !== '1') fail(403, 'csrf');
    const o = req.headers.get('origin');
    if (o && o !== url.origin) fail(403, 'csrf');
  }

  if (path === '/status' && m === 'GET') {
    const admin = await env.MEDIA.get('admin');
    return json({ hasAdmin: !!admin, loggedIn: await authed(req, env) });
  }
  if (path === '/setup' && m === 'POST') {
    const b = await req.json().catch(() => ({}));
    const want = await env.MEDIA.get('setup');
    if (!want || !b.token || !eq(await sha(String(b.token)), want)) fail(403, 'invalid_setup_link');
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(400, 'invalid_email');
    if (String(b.password || '').length < 10) fail(400, 'weak_password');
    await env.MEDIA.put('admin', JSON.stringify({ email, hash: await hashPw(String(b.password)) }));
    await env.MEDIA.delete('setup');
    return json({ ok: true });
  }
  if (path === '/login' && m === 'POST') {
    const ip = req.headers.get('cf-connecting-ip') || 'x';
    const rk = 'rl:' + await sha(ip);
    const tries = +(await env.MEDIA.get(rk)) || 0;
    if (tries >= 8) fail(429, 'too_many_attempts');
    const b = await req.json().catch(() => ({}));
    const admin = await kvJson(env, 'admin', null);
    const ok = await checkPw(String(b.password || ''), admin && admin.hash);
    if (!admin || !ok || String(b.email || '').trim().toLowerCase() !== admin.email) {
      await env.MEDIA.put(rk, String(tries + 1), { expirationTtl: 900 });
      fail(401, 'wrong_login');
    }
    const token = rnd(32);
    await env.MEDIA.put('sess:' + await sha(token), '1', { expirationTtl: 60 * 60 * 24 * 30 });
    return json({ ok: true }, 200, { 'set-cookie': `abw_admin=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000` });
  }
  if (path === '/logout' && m === 'POST') {
    const t = cookie(req, 'abw_admin');
    if (t) await env.MEDIA.delete('sess:' + await sha(t));
    return json({ ok: true }, 200, { 'set-cookie': 'abw_admin=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });
  }

  if (!(await authed(req, env))) fail(401, 'login_required');

  if (path === '/text' && m === 'GET') {
    const page = url.searchParams.get('page') || '/';
    const [fields, saved] = await Promise.all([textFields(ctx, page), kvJson(env, 'text:' + page, {})]);
    return json({
      pages: { ...PAGES, shared: 'Header & footer (all pages)' },
      fields: fields.map(f => ({
        key: f.key, original: f.text, tag: f.tag,
        group: f.shared ? f.region : f.section ? f.section.title : 'Other',
        value: (saved.edit && saved.edit[f.key]) || f.text,
        add: (saved.add && saved.add[f.key]) || '', canAdd: f.after !== null,
        canHide: !!f.hide, hidden: !!(saved.hide && saved.hide.includes(f.key)),
        list: f.list ? f.list.key : '', items: (f.list && saved.items && saved.items[f.list.key]) || '',
        section: !f.shared && f.section && f.section.key && !f.section.keep ? f.section.key : '',
        sectionHidden: !!(f.section && saved.hideSections && saved.hideSections.includes(f.section.key)),
      })),
    });
  }
  if (path === '/text' && m === 'POST') {
    const b = await req.json().catch(() => ({}));
    const page = String(b.page || '');
    const fields = new Map((await textFields(ctx, page)).map(f => [f.key, f]));
    const saved = await kvJson(env, 'text:' + page, {});
    const edit = { ...saved.edit }, add = { ...saved.add }, items = { ...saved.items };
    const hide = new Set(saved.hide), hideSections = new Set(saved.hideSections);
    const all = [...fields.values()];
    for (const [key, v] of Object.entries(b.lists || {})) {
      if (!all.some(f => f.list && f.list.key === key)) fail(409, 'text_changed');
      const rows = String(v ?? '').replace(/\r/g, '').trim().slice(0, 2000);
      if (rows) items[key] = rows; else delete items[key];
    }
    for (const [key, off] of Object.entries(b.sections || {})) {
      if (!all.some(f => f.section && f.section.key === key && !f.section.keep)) fail(409, 'text_changed');
      if (off) hideSections.add(key); else hideSections.delete(key);
    }
    for (const [key, v] of Object.entries(b.values || {})) {
      const f = fields.get(key);
      if (!f) fail(409, 'text_changed');
      const value = String(v.value ?? '').replace(/\s+/g, ' ').trim().slice(0, 2000);
      if (!value || value === f.text) delete edit[key]; else edit[key] = value;
      const extra = String(v.add ?? '').replace(/\r/g, '').trim().slice(0, 5000);
      if (!extra || f.after === null) delete add[key]; else add[key] = extra;
      if (v.hidden && f.hide) hide.add(key); else hide.delete(key);
    }
    const store = { edit, add, items, hide: [...hide], hideSections: [...hideSections] };
    if (Object.values(store).some(x => Object.keys(x).length)) await env.MEDIA.put('text:' + page, JSON.stringify(store));
    else await env.MEDIA.delete('text:' + page);
    return json({ ok: true });
  }
  if (path === '/logo' && m === 'GET') return json({ logo: await env.MEDIA.get('logo') });
  if (path === '/logo' && m === 'POST') {
    const file = (await req.formData()).get('file');
    if (!file || typeof file === 'string') fail(400, 'no_file');
    if (file.size > 1024 * 1024) fail(413, 'logo_too_big');
    const bytes = await file.arrayBuffer();
    if (hex(bytes.slice(0, 8)) !== '89504e470d0a1a0a') fail(400, 'unsupported_logo');
    const id = crypto.randomUUID();
    await env.MEDIA.put('f:' + id, bytes, { metadata: { mime: 'image/png' } });
    await env.MEDIA.put('logo', id);
    return json({ ok: true, logo: id });
  }
  if (path === '/logo' && m === 'DELETE') {
    await env.MEDIA.delete('logo');
    return json({ ok: true });
  }

  if (path === '/items' && m === 'GET') {
    const [items, hidden, originals] = await Promise.all([kvJson(env, 'items', []), kvJson(env, 'hidden', []), originalPhotos(ctx)]);
    return json({ items, hidden, originals, cats: CATS });
  }
  if (path === '/upload' && m === 'POST') {
    const f = await req.formData();
    const file = f.get('file'), small = f.get('small');
    if (!file || typeof file === 'string') fail(400, 'no_file');
    const type = file.type.startsWith('video/') ? 'video' : file.type.startsWith('image/') ? 'image' : null;
    if (!type) fail(400, 'unsupported_file');
    if (type === 'video' && !/^video\/(mp4|webm|quicktime)$/.test(file.type)) fail(400, 'video_format');
    if (file.size > (type === 'video' ? MAX_VIDEO : MAX_IMAGE)) fail(413, 'file_too_big');
    const cat = CATS[f.get('cat')] ? f.get('cat') : 'ext';
    const id = crypto.randomUUID();
    await env.MEDIA.put('f:' + id, file.stream(), { metadata: { mime: file.type } });
    if (small && typeof small !== 'string' && small.size < MAX_IMAGE) await env.MEDIA.put('f:' + id + '-sm', small.stream(), { metadata: { mime: small.type } });
    const items = await kvJson(env, 'items', []);
    items.unshift({ id, type, cat, title: String(f.get('title') || '').slice(0, 120), w: +f.get('w') || 0, h: +f.get('h') || 0, mime: file.type, size: file.size, sm: !!(small && typeof small !== 'string'), at: Date.now() });
    await env.MEDIA.put('items', JSON.stringify(items));
    return json({ ok: true, id });
  }
  let mm = path.match(/^\/items\/([0-9a-f-]{36})$/);
  if (mm && m === 'DELETE') {
    const items = await kvJson(env, 'items', []);
    const it = items.find(x => x.id === mm[1]);
    if (!it) fail(404, 'not_found');
    await env.MEDIA.put('items', JSON.stringify(items.filter(x => x.id !== it.id)));
    await Promise.all([env.MEDIA.delete('f:' + it.id), env.MEDIA.delete('f:' + it.id + '-sm')]);
    return json({ ok: true });
  }
  if (mm && m === 'PUT') {
    const b = await req.json().catch(() => ({}));
    const items = await kvJson(env, 'items', []);
    const it = items.find(x => x.id === mm[1]);
    if (!it) fail(404, 'not_found');
    if (b.title !== undefined) it.title = String(b.title).slice(0, 120);
    if (CATS[b.cat]) it.cat = b.cat;
    await env.MEDIA.put('items', JSON.stringify(items));
    return json({ ok: true });
  }
  if (path === '/hidden' && m === 'POST') {
    const b = await req.json().catch(() => ({}));
    const src = String(b.src || '');
    if (!/^\/assets\/img\/[\w.-]+$/.test(src)) fail(400, 'invalid');
    let hidden = await kvJson(env, 'hidden', []);
    hidden = b.hide ? [...new Set([...hidden, src])] : hidden.filter(x => x !== src);
    await env.MEDIA.put('hidden', JSON.stringify(hidden));
    return json({ ok: true, hidden });
  }
  fail(404, 'not_found');
}
// The editable text of one page, read from the original file.
async function textFields(ctx, page) {
  if (page !== 'shared' && !Object.hasOwn(PAGES, page)) fail(404, 'not_found');
  const res = await ctx.env.ASSETS.fetch(new URL(page === 'shared' ? '/' : page, ctx.request.url));
  return scan(await res.text()).filter(f => f.shared === (page === 'shared'));
}
async function authed(req, env) {
  const t = cookie(req, 'abw_admin');
  if (!t || !/^[0-9a-f]{64}$/.test(t)) return false;
  return !!(await env.MEDIA.get('sess:' + await sha(t)));
}

/* ---------------------------------------------------------------- media files */
async function media(ctx, name) {
  const { env, request } = ctx;
  const m = name.match(/^([0-9a-f-]{36})(-sm)?(\.\w{2,5})?$/);
  if (!m || !env.MEDIA) return new Response('Not found', { status: 404 });
  const key = 'f:' + m[1] + (m[2] || '');
  const headers = { 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' };
  const range = request.headers.get('range');
  if (range) {
    const { value, metadata } = await env.MEDIA.getWithMetadata(key, { type: 'arrayBuffer' });
    if (!value) return new Response('Not found', { status: 404 });
    const size = value.byteLength, r = /bytes=(\d*)-(\d*)/.exec(range);
    let start = r && r[1] ? +r[1] : 0, end = r && r[2] ? Math.min(+r[2], size - 1) : size - 1;
    if (r && !r[1] && r[2]) { start = Math.max(0, size - +r[2]); end = size - 1; }
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    return new Response(value.slice(start, end + 1), { status: 206, headers: { ...headers, 'content-type': (metadata && metadata.mime) || 'application/octet-stream', 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) } });
  }
  const { value, metadata } = await env.MEDIA.getWithMetadata(key, { type: 'stream' });
  if (!value) return new Response('Not found', { status: 404 });
  return new Response(value, { headers: { ...headers, 'content-type': (metadata && metadata.mime) || 'application/octet-stream' } });
}

/* ---------------------------------------------------------------- "Our Work" page */
async function originalPhotos(ctx) {
  const res = await ctx.env.ASSETS.fetch(new URL('/our-work', ctx.request.url));
  const html = await res.text();
  return [...html.matchAll(/<figure[^>]*>\s*<img src="([^"]+)" data-full="([^"]+)" alt="([^"]*)"/g)].map(m => ({ sm: m[1], src: m[2], alt: m[3] }));
}
async function gallery(ctx, res) {
  if (!ctx.env.MEDIA || res.status !== 200 || !(res.headers.get('content-type') || '').includes('text/html')) return res;
  const [items, hidden] = await Promise.all([kvJson(ctx.env, 'items', []), kvJson(ctx.env, 'hidden', [])]);
  if (!items.length && !hidden.length) return res;
  let html = await res.text();
  // hide original photos the admin removed
  for (const src of hidden) {
    const s = src.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    html = html.replace(new RegExp(`<figure[^>]*>(?:(?!</figure>)[\\s\\S])*?data-full="${s}"[\\s\\S]*?</figure>`, 'g'), '');
  }
  const photos = items.filter(i => i.type === 'image'), videos = items.filter(i => i.type === 'video');
  const fig = i => `<figure data-cat="${esc(i.cat)}" class="reveal"><img src="/media/${i.id}${i.sm ? '-sm' : ''}" data-full="/media/${i.id}" alt="${esc((i.title || CATS[i.cat] || 'Brickwork') + ' by Art Brickwork Ltd')}" loading="lazy"><figcaption>${esc(i.title || CATS[i.cat])}<small>${esc(CATS[i.cat] || '')}</small></figcaption></figure>`;
  if (photos.length) html = html.replace('<div class="gallery">', '<div class="gallery">' + photos.map(fig).join(''));
  if (videos.length) {
    const vs = `<section class="section"><div class="container"><div class="section-head"><span class="eyebrow">Videos</span><h2>Our work on video</h2></div>
<div class="grid grid-3">${videos.map(v => `<figure class="reveal" style="margin:0"><video src="/media/${v.id}" controls preload="metadata" playsinline style="width:100%;border-radius:10px;background:#000;aspect-ratio:${v.w && v.h ? `${v.w}/${v.h}` : '16/9'}"></video>${v.title ? `<figcaption style="margin-top:8px">${esc(v.title)}</figcaption>` : ''}</figure>`).join('')}</div></div></section>`;
    html = html.replace('<div class="lightbox"', vs + '\n<div class="lightbox"');
  }
  const h = new Headers(res.headers);
  h.delete('content-length'); h.delete('etag');
  h.set('cache-control', 'public, max-age=0, must-revalidate');
  return new Response(html, { status: 200, headers: h });
}

/* ---------------------------------------------------------------- admin page */
function adminPage() {
  return new Response(ADMIN_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow', 'x-frame-options': 'DENY', 'referrer-policy': 'same-origin',
    'content-security-policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'" } });
}

const ADMIN_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Admin · Art Brickwork</title>
<link rel="icon" href="/favicon.ico"><link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700&family=Playfair+Display:wght@700&display=swap" rel="stylesheet">
<style>
*{box-sizing:border-box}body{margin:0;font:16px/1.5 Inter,system-ui,sans-serif;background:#f6f1ec;color:#2a211c}
header{background:#2a211c;color:#fff;padding:14px 20px;display:flex;align-items:center;gap:12px;justify-content:space-between}
header b{font:700 20px 'Playfair Display',serif}header a{color:#f0c9a8}
main{max-width:1100px;margin:0 auto;padding:22px 16px 60px}
.card{background:#fff;border-radius:14px;padding:22px;box-shadow:0 2px 14px #0000000f;margin-bottom:20px}
h1,h2{font-family:'Playfair Display',serif;margin:0 0 12px}h2{font-size:22px}
label{display:block;font-weight:600;font-size:14px;margin:12px 0 6px}
input,select{width:100%;padding:12px;border:1px solid #d9cfc6;border-radius:10px;font:inherit;background:#fff}
button{font:inherit;font-weight:600;border:0;border-radius:10px;padding:12px 18px;cursor:pointer;background:#a8432a;color:#fff}
button.ghost{background:#efe6de;color:#2a211c}button.danger{background:#fff;color:#a8432a;border:1px solid #e3c1b6;padding:8px 12px;font-size:14px}
button:disabled{opacity:.6;cursor:wait}
.auth{max-width:420px;margin:40px auto}.err{color:#b3261e;min-height:22px;margin-top:10px;font-weight:600}.ok{color:#2e7d32}
.drop{border:2px dashed #cbb9a9;border-radius:14px;padding:26px;text-align:center;background:#fbf8f5;cursor:pointer}
.drop.on{border-color:#a8432a;background:#fff3ec}.drop b{font-size:18px}
.row{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:640px){.row{grid-template-columns:1fr}}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px}
.it{background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 1px 8px #0000000f;display:flex;flex-direction:column}
.it img,.it video{width:100%;aspect-ratio:4/3;object-fit:cover;display:block;background:#222}
.it .b{padding:10px;display:flex;flex-direction:column;gap:6px;font-size:13px}.it.off img{opacity:.3}
.tag{display:inline-block;background:#efe6de;border-radius:20px;padding:2px 10px;font-size:12px}
.prog{height:8px;background:#efe6de;border-radius:8px;overflow:hidden;margin-top:12px;display:none}.prog i{display:block;height:100%;width:0;background:#a8432a;transition:width .2s}
.muted{color:#7a6a5e;font-size:14px}
.tabs{max-width:1100px;margin:18px auto 0;padding:0 16px;display:flex;gap:8px}.tabs[hidden]{display:none}.tabs button{background:#efe6de;color:#2a211c}.tabs button.on{background:#a8432a;color:#fff}
textarea{width:100%;padding:12px;border:1px solid #d9cfc6;border-radius:10px;font:inherit;background:#fff;resize:vertical}
.tf{border-top:1px solid #efe6de;padding:12px 0}.tf label{margin-top:0}.tf textarea.changed{border-color:#a8432a;background:#fff8f4}
.tf .acts{display:flex;gap:14px;flex-wrap:wrap;margin-top:6px}.tf.off .val,.card.off .tf{opacity:.45}.state{color:#b3261e;font-weight:600;font-size:13px}.secbar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:10px}button.link{background:none;color:#a8432a;padding:0;font-size:13px;text-decoration:underline}
.savebar{position:sticky;bottom:0;background:#fff;border-radius:14px;box-shadow:0 -2px 14px #0000001f;padding:12px 16px;display:flex;gap:14px;align-items:center;flex-wrap:wrap}
.logobox{width:104px;height:104px;object-fit:contain;border-radius:20px;border:1px solid #d9cfc6;background:#fff}
</style></head><body><header><b>Art Brickwork · Admin</b><span id="hd"></span></header><nav class="tabs" id="tabs" hidden><button data-tab="photos" class="on">Photos</button><button data-tab="text">Text</button><button data-tab="logo">Logo</button></nav><main id="app"><p class="muted">Loading…</p></main>
<script>
const $=s=>document.querySelector(s), app=$('#app');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const MSG={wrong_login:'Wrong email or password.',too_many_attempts:'Too many attempts. Try again in 15 minutes.',invalid_setup_link:'This setup link is not valid or was already used.',weak_password:'Password must be at least 10 characters.',invalid_email:'Please enter a valid email.',file_too_big:'File is too big (photos max 8 MB, videos max 24 MB).',video_format:'Video must be MP4, WebM or MOV.',unsupported_file:'Only photos and videos can be uploaded.',storage_not_connected:'Storage is not connected yet.',login_required:'Please log in again.',text_changed:'The page has changed since you opened it. Please reload and try again.',logo_too_big:'The logo file is too big.',unsupported_logo:'Please choose a PNG, JPG or WebP image.'};
async function api(p,o={}){const r=await fetch('/api/admin'+p,{method:o.method||((o.body||o.json!==undefined)?'POST':'GET'),headers:{'x-abw':'1',...(o.json!==undefined?{'content-type':'application/json'}:{})},body:o.json!==undefined?JSON.stringify(o.json):o.body,credentials:'same-origin'});
 const d=await r.json().catch(()=>({}));if(!r.ok){const e=new Error(MSG[d.error]||d.error||('Error '+r.status));e.code=d.error;throw e}return d}
async function start(){
 const st=await api('/status');const setup=(location.hash.match(/setup=([0-9a-f]+)/)||[])[1];
 if(setup&&!st.loggedIn)return setupView(setup);
 if(!st.loggedIn)return loginView(st.hasAdmin);
 return dash();
}
function setupView(token){
 app.innerHTML='<div class="card auth"><h1>Create your admin account</h1><p class="muted">Choose the email and password you will use to log in.</p><form id="f"><label>Email<input name="email" type="email" required autocomplete="username"></label><label>Password (min. 10 characters)<input name="password" type="password" minlength="10" required autocomplete="new-password"></label><label>Repeat password<input name="password2" type="password" minlength="10" required autocomplete="new-password"></label><br><button>Create account</button><div class="err" id="err"></div></form></div>';
 $('#f').onsubmit=async e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.target));if(f.password!==f.password2)return $('#err').textContent='Passwords do not match.';
  try{await api('/setup',{json:{token,email:f.email,password:f.password}});history.replaceState(null,'',location.pathname);loginView(true,f.email,'Account created. Please log in.')}catch(x){$('#err').textContent=x.message}};
}
function loginView(has,email='',note=''){
 $('#tabs').hidden=true;dirty=false;
 app.innerHTML='<div class="card auth"><h1>Admin login</h1>'+(has?'':'<p class="muted">No admin account yet. Use the setup link you received.</p>')+(note?'<p class="ok">'+esc(note)+'</p>':'')+'<form id="f"><label>Email<input name="email" type="email" required autocomplete="username" value="'+esc(email)+'"></label><label>Password<input name="password" type="password" required autocomplete="current-password"></label><br><button>Log in</button><div class="err" id="err"></div></form></div>';
 $('#f').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;try{await api('/login',{json:Object.fromEntries(new FormData(e.target))});dash()}catch(x){$('#err').textContent=x.message}finally{b.disabled=false}};
}
let D;
async function dash(){
 D=await api('/items');
 setTab('photos');
 $('#hd').innerHTML='<a href="/our-work" target="_blank">View gallery ↗</a> &nbsp; <button class="ghost" id="lo" style="padding:8px 12px">Log out</button>';
 $('#lo').onclick=async()=>{await api('/logout',{json:{}});$('#hd').innerHTML='';loginView(true)};
 const opts=Object.entries(D.cats).map(([k,v])=>'<option value="'+k+'">'+esc(v)+'</option>').join('');
 app.innerHTML='<div class="card"><h2>Add photos or videos</h2><div class="row"><div><label>Category</label><select id="cat">'+opts+'</select></div><div><label>Title (optional)</label><input id="title" placeholder="e.g. Garden wall in Croydon"></div></div><br><div class="drop" id="drop"><b>Click here or drop photos / videos</b><div class="muted">Photos are resized automatically. Videos: MP4, max 24 MB.</div></div><input type="file" id="file" accept="image/*,video/mp4,video/webm,video/quicktime" multiple hidden><div class="prog" id="prog"><i></i></div><div class="err" id="uerr"></div></div>'
 +'<div class="card"><h2>Your uploads ('+D.items.length+')</h2>'+(D.items.length?'<div class="grid">'+D.items.map(i=>'<div class="it">'+(i.type==='video'?'<video src="/media/'+i.id+'" preload="metadata" muted playsinline controls></video>':'<img src="/media/'+i.id+(i.sm?'-sm':'')+'" alt="">')+'<div class="b"><span class="tag">'+esc(i.type==='video'?'Video':(D.cats[i.cat]||''))+'</span><span>'+esc(i.title||'')+'</span><button class="danger" data-del="'+i.id+'">Delete</button></div></div>').join('')+'</div>':'<p class="muted">Nothing uploaded yet.</p>')+'</div>'
 +'<div class="card"><h2>Original gallery photos</h2><p class="muted">Hide a photo to remove it from the website. You can show it again later.</p><div class="grid">'+D.originals.map(o=>{const off=D.hidden.includes(o.src);return '<div class="it'+(off?' off':'')+'"><img src="'+esc(o.sm)+'" alt="" loading="lazy"><div class="b"><span>'+esc(o.alt.replace(/ by Art Brickwork Ltd$/,''))+'</span><button class="'+(off?'ghost':'danger')+'" data-hide="'+esc(o.src)+'" data-off="'+(off?1:0)+'">'+(off?'Show again':'Hide')+'</button></div></div>'}).join('')+'</div></div>';
 const fi=$('#file'),dr=$('#drop');dr.onclick=()=>fi.click();fi.onchange=()=>upload([...fi.files]);
 dr.ondragover=e=>{e.preventDefault();dr.classList.add('on')};dr.ondragleave=()=>dr.classList.remove('on');dr.ondrop=e=>{e.preventDefault();dr.classList.remove('on');upload([...e.dataTransfer.files])};
 document.querySelectorAll('[data-del]').forEach(b=>b.onclick=async()=>{if(!confirm('Delete this from the website?'))return;b.disabled=true;try{await api('/items/'+b.dataset.del,{method:'DELETE'});dash()}catch(x){alert(x.message);b.disabled=false}});
 document.querySelectorAll('[data-hide]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api('/hidden',{json:{src:b.dataset.hide,hide:b.dataset.off!=='1'}});dash()}catch(x){alert(x.message);b.disabled=false}});
}
function toJpeg(file,max){return new Promise((res,rej)=>{const img=new Image();img.onload=()=>{const s=Math.min(1,max/Math.max(img.width,img.height));const c=document.createElement('canvas');c.width=Math.round(img.width*s);c.height=Math.round(img.height*s);c.getContext('2d').drawImage(img,0,0,c.width,c.height);c.toBlob(b=>b?res({blob:b,w:c.width,h:c.height}):rej(new Error('Could not read this photo.')),'image/jpeg',.85);URL.revokeObjectURL(img.src)};img.onerror=()=>rej(new Error('Could not read this photo (try JPG or PNG).'));img.src=URL.createObjectURL(file)})}
function videoSize(file){return new Promise(r=>{const v=document.createElement('video');v.preload='metadata';v.onloadedmetadata=()=>{r({w:v.videoWidth,h:v.videoHeight});URL.revokeObjectURL(v.src)};v.onerror=()=>r({w:0,h:0});v.src=URL.createObjectURL(file)})}
function send(fd,onp){return new Promise((res,rej)=>{const x=new XMLHttpRequest();x.open('POST','/api/admin/upload');x.setRequestHeader('x-abw','1');x.upload.onprogress=e=>e.lengthComputable&&onp(e.loaded/e.total);x.onload=()=>{let d={};try{d=JSON.parse(x.responseText)}catch{}x.status<300?res(d):rej(new Error(MSG[d.error]||d.error||'Upload failed'))};x.onerror=()=>rej(new Error('Network error'));x.send(fd)})}
async function upload(files){
 const err=$('#uerr'),pg=$('#prog'),bar=pg.querySelector('i');err.textContent='';pg.style.display='block';
 for(let n=0;n<files.length;n++){const f=files[n];try{const fd=new FormData();fd.append('cat',$('#cat').value);fd.append('title',$('#title').value);
  if(f.type.startsWith('video/')){if(f.size>24*1024*1024)throw new Error(f.name+': video is bigger than 24 MB.');const s=await videoSize(f);fd.append('file',f,f.name);fd.append('w',s.w);fd.append('h',s.h)}
  else if(f.type.startsWith('image/')){const big=await toJpeg(f,2000),sm=await toJpeg(f,900);fd.append('file',big.blob,'photo.jpg');fd.append('small',sm.blob,'photo-sm.jpg');fd.append('w',big.w);fd.append('h',big.h)}
  else throw new Error(f.name+': only photos and videos.');
  await send(fd,p=>bar.style.width=((n+p)/files.length*100)+'%')}catch(x){err.textContent=x.message}}
 bar.style.width='100%';setTimeout(dash,400);
}
/* tabs, text editor and logo */
let dirty=false,textPage='/';
function setTab(name){$('#tabs').hidden=false;dirty=false;document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('on',b.dataset.tab===name))}
const leave=()=>!dirty||confirm('You have unsaved text changes. Leave without saving?');
const showError=e=>{if(e.code==='login_required')return loginView(true);app.innerHTML='<div class="card"><p class="err">'+esc(e.message)+'</p></div>'};
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{if(!leave())return;dirty=false;const t=b.dataset.tab;(t==='photos'?dash():t==='text'?textView(textPage):logoView()).catch(showError)});
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=''}});
const KIND={h1:'Main heading',h2:'Heading',h3:'Small heading',h4:'Small heading',p:'Paragraph',li:'List item',a:'Button or link',button:'Button',summary:'Question',figcaption:'Photo caption',small:'Small text',cite:'Client name'};
async function textView(page,note){
 const d=await api('/text?page='+encodeURIComponent(page));textPage=page;setTab('text');
 const opts=Object.entries(d.pages).map(([k,v])=>'<option value="'+esc(k)+'"'+(k===page?' selected':'')+'>'+esc(v)+'</option>').join('');
 const groups=[];d.fields.forEach((f,i)=>{let g=groups[groups.length-1];if(!g||g.name!==f.group){g={name:f.group,section:f.section,off:f.sectionHidden,html:''};groups.push(g)}
  g.html+='<div class="tf'+(f.hidden?' off':'')+'" data-i="'+i+'"><label>'+esc(KIND[f.tag]||'Text')+'<textarea class="val'+(f.value!==f.original?' changed':'')+'" lang="en-GB" spellcheck="true" maxlength="2000" rows="'+Math.min(6,Math.ceil((f.value.length+1)/80))+'">'+esc(f.value)+'</textarea></label>'
  +'<div class="acts"><button type="button" class="link restore"'+(f.value===f.original?' hidden':'')+'>Restore original</button>'+(f.canAdd?'<button type="button" class="link more"'+(f.add?' hidden':'')+'>+ Add paragraph below</button>':'')+(f.canHide?'<button type="button" class="link hide">'+(f.hidden?'Show again':'Hide')+'</button><span class="state"'+(f.hidden?'':' hidden')+'>Hidden on website</span>':'')+'</div>'
  +(f.canAdd?'<label class="extra"'+(f.add?'':' hidden')+'>Added paragraph (leave a blank line to start another; clear the box to remove)<textarea class="add" lang="en-GB" spellcheck="true" maxlength="5000" rows="3">'+esc(f.add)+'</textarea></label>':'')+'</div>'
  +(f.list?'<div class="tf lt" data-list="'+f.list+'"><button type="button" class="link additem"'+(f.items?' hidden':'')+'>+ Add item to this list</button><label class="extra"'+(f.items?'':' hidden')+'>New list items, one per line (clear the box to remove them)<textarea class="items" lang="en-GB" spellcheck="true" maxlength="2000" rows="3">'+esc(f.items)+'</textarea></label></div>':'')});
 app.innerHTML='<div class="card"><h2>Edit website text</h2><label>Page<select id="page">'+opts+'</select></label><p class="muted">Change the wording, then press Save. Changes can take about a minute to appear on the website.</p></div>'
  +groups.map(g=>'<div class="card'+(g.off?' off':'')+'"><h2>'+esc(g.name)+'</h2>'+(g.section?'<div class="secbar"><button type="button" class="ghost sec" data-sec="'+g.section+'" data-off="'+(g.off?1:0)+'">'+(g.off?'Show section':'Hide section')+'</button><span class="state"'+(g.off?'':' hidden')+'>This section is hidden on the website</span></div>':'')+g.html+'</div>').join('')
  +'<div class="savebar"><button id="save" disabled>Save changes</button><a href="'+(page==='shared'?'/':page)+'" target="_blank">View page ↗</a><span id="msg" class="ok">'+esc(note||'')+'</span></div>';
 const changed=new Set(),lists={},sections={},mark=()=>{dirty=true;$('#save').disabled=false;$('#msg').textContent=''},touch=box=>{changed.add(+box.dataset.i);mark()};
 $('#page').onchange=e=>{if(!leave()){e.target.value=page;return}dirty=false;textView(e.target.value).catch(showError)};
 document.querySelectorAll('.lt').forEach(box=>{const b=box.querySelector('.additem'),area=box.querySelector('.items');
  b.onclick=()=>{b.hidden=true;box.querySelector('.extra').hidden=false;area.focus()};
  area.oninput=()=>{lists[box.dataset.list]=area.value;mark()}});
 document.querySelectorAll('.sec').forEach(b=>b.onclick=()=>{const off=b.dataset.off!=='1';b.dataset.off=off?1:0;b.textContent=off?'Show section':'Hide section';b.nextElementSibling.hidden=!off;b.closest('.card').classList.toggle('off',off);sections[b.dataset.sec]=off;mark()});
 document.querySelectorAll('.tf[data-i]').forEach(box=>{const f=d.fields[+box.dataset.i],val=box.querySelector('.val'),restore=box.querySelector('.restore'),more=box.querySelector('.more'),hide=box.querySelector('.hide');
  if(hide)hide.onclick=()=>{const off=box.classList.toggle('off');hide.textContent=off?'Show again':'Hide';box.querySelector('.state').hidden=!off;touch(box)};
  box.oninput=()=>{touch(box);restore.hidden=val.value===f.original;val.classList.toggle('changed',val.value!==f.original)};
  restore.onclick=()=>{val.value=f.original;box.oninput()};
  if(more)more.onclick=()=>{more.hidden=true;const x=box.querySelector('.extra');x.hidden=false;x.querySelector('textarea').focus()}});
 $('#save').onclick=async()=>{const values={};changed.forEach(i=>{const box=document.querySelector('.tf[data-i="'+i+'"]'),a=box.querySelector('.add');values[d.fields[i].key]={value:box.querySelector('.val').value,add:a?a.value:'',hidden:box.classList.contains('off')}});
  const b=$('#save'),msg=$('#msg');b.disabled=true;msg.className='muted';msg.textContent='Saving…';
  try{await api('/text',{json:{page,values,lists,sections}});dirty=false;changed.clear();msg.className='ok';msg.textContent='Saved. It can take about a minute to appear on the website.'}
  catch(x){b.disabled=false;msg.className='err';msg.textContent=x.message}};
}
async function logoView(note){
 const d=await api('/logo');setTab('logo');
 const current=d.logo?'/media/'+d.logo:'/assets/img/logo-badge.png';
 app.innerHTML='<div class="card"><h2>Website logo</h2><p class="muted">The small square logo at the top and bottom of every page. A square image works best. The company name beside it is edited under Text.</p>'
  +'<img class="logobox" id="prev" src="'+current+'" alt="Current logo"><p class="muted" id="state">'+(d.logo?'Your uploaded logo is in use.':'The original logo is in use.')+'</p>'
  +'<label>Choose a new logo (PNG, JPG or WebP)<input type="file" id="lf" accept="image/png,image/jpeg,image/webp"></label><br>'
  +'<button id="lsave" disabled>Save new logo</button> '+(d.logo?'<button class="ghost" id="lreset">Restore original logo</button>':'')+'<div class="err" id="lerr"></div><p class="ok">'+esc(note||'')+'</p></div>';
 let blob;const err=$('#lerr');
 $('#lf').onchange=async e=>{err.textContent='';$('#lsave').disabled=true;const f=e.target.files[0];if(!f)return;
  try{if(!['image/png','image/jpeg','image/webp'].includes(f.type))throw new Error(MSG.unsupported_logo);blob=await toPng(f,256);$('#prev').src=URL.createObjectURL(blob);$('#state').textContent='Preview – not saved yet.';$('#lsave').disabled=false}catch(x){err.textContent=x.message}};
 $('#lsave').onclick=async()=>{$('#lsave').disabled=true;try{const fd=new FormData();fd.append('file',blob,'logo.png');await api('/logo',{body:fd});await logoView('Logo saved. It can take about a minute to appear on the website.')}catch(x){err.textContent=x.message;$('#lsave').disabled=false}};
 if(d.logo)$('#lreset').onclick=async()=>{try{await api('/logo',{method:'DELETE'});await logoView('Original logo restored.')}catch(x){err.textContent=x.message}};
}
function toPng(file,max){return new Promise((res,rej)=>{const img=new Image();img.onload=()=>{const s=Math.min(1,max/Math.max(img.width,img.height));const c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.width*s));c.height=Math.max(1,Math.round(img.height*s));c.getContext('2d').drawImage(img,0,0,c.width,c.height);c.toBlob(b=>b?res(b):rej(new Error('Could not read this image.')),'image/png');URL.revokeObjectURL(img.src)};img.onerror=()=>rej(new Error('Could not read this image.'));img.src=URL.createObjectURL(file)})}
start().catch(e=>app.innerHTML='<div class="card"><p class="err">'+esc(e.message)+'</p></div>');
</script></body></html>`;
