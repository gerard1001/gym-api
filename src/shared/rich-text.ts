/**
 * Rich text for gym posts: a small allowlist of HTML (what the web's Tiptap editor makes).
 *
 * The output is rebuilt from scratch, never copied: every piece of text is escaped, only the tags
 * below are written (without any attribute except a checked `href` on links), and unknown markup is
 * dropped — so whatever comes in, nothing that can run script comes out. A malformed input can only
 * turn into odd text, never into live HTML.
 */

/** The tags kept. */
export const RICH_TEXT_TAGS = ['p', 'br', 'h2', 'h3', 'strong', 'em', 'u', 's', 'a', 'ul', 'ol', 'li', 'blockquote', 'hr'] as const;
type Tag = (typeof RICH_TEXT_TAGS)[number];

/** Longest HTML accepted (characters). */
export const RICH_TEXT_MAX = 50_000;

const VOID = new Set<Tag>(['br', 'hr']);
const BLOCK = new Set<Tag>(['p', 'h2', 'h3', 'ul', 'ol', 'li', 'blockquote', 'hr']);
/** Other spellings of kept tags. */
const ALIAS: Record<string, Tag> = { b: 'strong', i: 'em', strike: 's', del: 's', h1: 'h2', h4: 'h3', h5: 'h3', h6: 'h3', div: 'p' };
/** Dropped together with everything inside them. */
const DROP_WITH_CONTENT = new Set(['script', 'style', 'iframe', 'object', 'embed', 'noscript', 'template', 'textarea', 'select', 'option', 'svg', 'math', 'title', 'head', 'frame', 'frameset', 'noembed', 'noframes', 'xmp', 'plaintext']);
const SAFE_URL = /^(https?:\/\/|mailto:|tel:)/i;

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** "&amp;" → "&", "&#39;" / "&#x27;" → "'" (other named entities are left as written). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s: string) => escapeText(s).replace(/"/g, '&quot;');

/** A link target, or null when it is not http(s) / mailto / tel. */
function safeHref(raw: string): string | null {
  // Browsers ignore control characters and spaces inside the scheme ("java\tscript:").
  const v = decodeEntities(raw)
    .replace(/[\u0000- \u007f-\u009f]/g, (c) => (c === ' ' ? '%20' : ''))
    .trim();
  if (!SAFE_URL.test(v) || v.length > 2000) return null;
  return v;
}

/** "youtube:ID" / "vimeo:ID" from an embed (its data-video or iframe src), or null. */
function videoOf(s: string): string | null {
  const own = /data-video\s*=\s*["']?(youtube:[A-Za-z0-9_-]{11}|vimeo:\d{1,12})["'\s>]/i.exec(`${s} `)?.[1];
  if (own) return own.replace(/^\w+/, (p) => p.toLowerCase());
  const yt = /src\s*=\s*["']?https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{11})(?=[?"'\s>&]|$)/i.exec(s)?.[1];
  if (yt) return `youtube:${yt}`;
  const vimeo = /src\s*=\s*["']?https:\/\/player\.vimeo\.com\/video\/(\d{1,12})(?=[?"'\s>&/]|$)/i.exec(s)?.[1];
  return vimeo ? `vimeo:${vimeo}` : null;
}

/** Most images an article may hold in its text. */
export const RICH_TEXT_MAX_IMAGES = 20;

/** Image names (data-image) in clean rich text. */
export function richTextImages(html: string): string[] {
  return [...html.matchAll(/<img data-image="([^"]+)"/g)].map((m) => m[1]);
}

/** Clean rich text with only the images in `allowed` (others are removed). */
export function keepRichTextImages(html: string, allowed: Set<string>): string {
  return html.replace(/<img data-image="([^"]+)" alt="[^"]*">/g, (m, name: string) => (allowed.has(name) ? m : ''));
}

/**
 * Stored rich text → HTML to show or edit: each image gets its src (null = not shown), each video
 * the editor's embed (Tiptap's YouTube shape), built here from the id alone.
 */
export function renderRichText(html: string, imageUrl: (name: string) => string | null): string {
  return html
    .replace(/<img data-image="([^"]+)" alt="([^"]*)">/g, (_, name: string, alt: string) => {
      const url = imageUrl(name);
      return url ? `<img src="${escapeAttr(url)}" data-image="${name}" alt="${alt}" loading="lazy">` : '';
    })
    .replace(/<figure data-video="(youtube|vimeo):([A-Za-z0-9_-]+)"><\/figure>/g, (_, kind: string, id: string) => {
      const src = kind === 'youtube' ? `https://www.youtube-nocookie.com/embed/${id}` : `https://player.vimeo.com/video/${id}`;
      const attr = kind === 'youtube' ? 'data-youtube-video' : 'data-vimeo-video';
      return `<div ${attr}="" data-video="${kind}:${id}"><iframe src="${src}" title="${kind === 'youtube' ? 'YouTube' : 'Vimeo'} video" loading="lazy" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen></iframe></div>`;
    });
}

// <!-- comment -->, <!doctype …>, <?…>, a start/end tag with attributes.
const TOKEN = /<!--[\s\S]*?(?:-->|$)|<![^>]*>?|<\?[^>]*>?|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?|\s*\/)*)\s*>/g;
const HREF = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i;

/** Clean HTML: only the allowed tags, safe links (opening in a new tab), escaped text. */
export function sanitizeRichText(input: string): string {
  const html = input.slice(0, RICH_TEXT_MAX * 2);
  const out: string[] = [];
  /** Open tags we wrote ('' = a link we dropped: its end tag is ignored, its text kept). */
  const stack: (Tag | '')[] = [];
  let autoP = false;

  const openBlock = () => {
    if (autoP) {
      closeTo('p');
      autoP = false;
    }
  };
  const ensureInline = () => {
    // Text or inline markup outside any block goes into a paragraph.
    if (!stack.some((t) => t && BLOCK.has(t))) {
      out.push('<p>');
      stack.push('p');
      autoP = true;
    }
  };
  /** Before a block: end an open paragraph / heading (they hold only text and inline markup) and, unless it is a list item, a list it would sit in directly. */
  const startBlock = (isItem = false) => {
    openBlock();
    const lastBlock = [...stack].reverse().find((t): t is Tag => !!t && BLOCK.has(t));
    if (lastBlock === 'p' || lastBlock === 'h2' || lastBlock === 'h3') closeTo(lastBlock);
    if (!isItem) {
      const list = Math.max(stack.lastIndexOf('ul'), stack.lastIndexOf('ol'));
      if (list >= 0 && stack.lastIndexOf('li') < list) closeTo(stack[list] as Tag);
    }
  };
  const closeTo = (tag: Tag) => {
    const i = stack.lastIndexOf(tag);
    if (i < 0) return;
    while (stack.length > i) {
      const t = stack.pop()!;
      if (t) out.push(`</${t}>`);
    }
  };
  const text = (raw: string) => {
    const t = decodeEntities(raw);
    if (!t) return;
    if (!t.trim() && !stack.some((x) => x && BLOCK.has(x))) return; // whitespace between blocks
    ensureInline();
    out.push(escapeText(t));
  };

  let last = 0;
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(html); m; m = TOKEN.exec(html)) {
    text(html.slice(last, m.index));
    last = TOKEN.lastIndex;
    const [, slash, rawName, attrs] = m;
    if (!rawName) continue; // comment, doctype, processing instruction
    const name = rawName.toLowerCase();
    // A video: an <iframe>, or the editor's wrapper around one. Read only its provider and id; the
    // embed is written by renderRichText, never copied.
    if (name === 'iframe' || ((name === 'div' || name === 'figure') && /\sdata-(youtube-video|vimeo-video|video)\b/i.test(attrs ?? ''))) {
      if (slash) continue;
      const lower = html.toLowerCase();
      const endAt = lower.indexOf(`</${name}`, last);
      // A wrapper's end tag comes after the iframe's own.
      const stop = name === 'iframe' || endAt < 0 ? endAt : lower.indexOf(`</${name}`, Math.max(endAt, lower.indexOf('</iframe', last) + 1));
      const close = stop < 0 ? -1 : html.indexOf('>', stop);
      const inside = html.slice(last, stop < 0 ? html.length : stop);
      last = close < 0 ? html.length : close + 1;
      TOKEN.lastIndex = last;
      const video = videoOf(`${attrs ?? ''} ${inside}`);
      if (video) {
        startBlock();
        out.push(`<figure data-video="${video}"></figure>`);
      }
      continue;
    }
    // An image uploaded for this post: kept by its name (data-image) only; src is filled in on read.
    if (name === 'img') {
      const file = /\sdata-image\s*=\s*["']?([0-9a-f-]{36}\.(?:png|jpg|webp))\b/i.exec(attrs ?? '')?.[1];
      if (file) {
        const altRaw = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i.exec(attrs ?? '');
        const alt = decodeEntities(altRaw?.[1] ?? altRaw?.[2] ?? altRaw?.[3] ?? '').trim().slice(0, 300);
        startBlock();
        out.push(`<img data-image="${file.toLowerCase()}" alt="${escapeAttr(alt)}">`);
      }
      continue;
    }
    if (DROP_WITH_CONTENT.has(name)) {
      if (!slash) {
        const end = html.toLowerCase().indexOf(`</${name}`, last);
        const close = end < 0 ? -1 : html.indexOf('>', end);
        last = close < 0 ? html.length : close + 1;
        TOKEN.lastIndex = last;
      }
      continue;
    }
    const tag = (ALIAS[name] ?? name) as Tag;
    if (!(RICH_TEXT_TAGS as readonly string[]).includes(tag)) continue; // unknown tag: keep its text only
    if (slash) {
      if (tag === 'a') {
        const i = Math.max(stack.lastIndexOf('a'), stack.lastIndexOf(''));
        if (i >= 0 && stack[i] === '') {
          stack.splice(i, 1);
          continue;
        }
      }
      if (!VOID.has(tag)) {
        closeTo(tag);
        if (tag === 'p') autoP = false;
      }
      continue;
    }
    if (BLOCK.has(tag)) {
      startBlock(tag === 'li');
      if (tag === 'li') {
        const list = Math.max(stack.lastIndexOf('ul'), stack.lastIndexOf('ol'));
        if (list < 0) {
          out.push('<ul>');
          stack.push('ul');
        } else if (stack.lastIndexOf('li') > list) closeTo('li');
      }
    } else ensureInline();
    if (tag === 'a') {
      if (stack.includes('a')) closeTo('a'); // no links inside links
      const h = HREF.exec(attrs ?? '');
      const href = h ? safeHref(h[1] ?? h[2] ?? h[3] ?? '') : null;
      if (!href) {
        stack.push('');
        continue;
      }
      out.push(`<a href="${escapeAttr(href)}" target="_blank" rel="noopener noreferrer nofollow">`);
      stack.push('a');
      continue;
    }
    out.push(`<${tag}>`);
    if (!VOID.has(tag)) stack.push(tag);
  }
  text(html.slice(last));
  while (stack.length) {
    const t = stack.pop()!;
    if (t) out.push(`</${t}>`);
  }
  return out.join('');
}

/** Plain text of clean rich text: paragraphs and list items on their own lines. */
export function richTextToPlain(html: string): string {
  return decodeEntities(
    html
      .replace(/<br>/g, '\n')
      .replace(/<li>/g, '• ')
      .replace(/<\/(p|h2|h3|li|blockquote)>|<hr>/g, '\n\n')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** About `max` characters of plain text for a card, cut at a word. */
export function richTextExcerpt(html: string, max = 200): string {
  const flat = richTextToPlain(html).replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?–—-]+$/, '')}…`;
}

/** Old plain-text posts: paragraphs on blank lines, line breaks kept. */
export function plainToRichText(text: string): string {
  const paras = text.replace(/\r\n?/g, '\n').trim().split(/\n{2,}/);
  return paras.map((p) => `<p>${escapeText(p).replace(/\n/g, '<br>')}</p>`).join('');
}
