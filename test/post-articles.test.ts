import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { expectError, expectStatus, phone, registerGym, startApp, unique, type Gym, type TestApp } from './harness';
import { plainToRichText, richTextExcerpt, richTextToPlain, sanitizeRichText } from '../src/shared';

describe('rich text: only the allowlist comes out', () => {
  it('keeps the editor’s formatting', () => {
    const html = '<h2>Title</h2><p>Hello <strong>world</strong>, <em>ok</em> <u>u</u> <s>s</s><br>next</p><ul><li><p>a</p></li></ul><ol><li>b</li></ol><blockquote><p>q</p></blockquote><hr>';
    assert.equal(sanitizeRichText(html), html);
  });

  it('removes scripts, event handlers, styles, unknown tags and unsafe links', () => {
    const cases: [string, string][] = [
      ['<script>alert(1)</script><p onclick="x()">hi</p>', '<p>hi</p>'],
      ['<img src=x onerror=alert(1)>text<iframe src=//evil></iframe>', '<p>text</p>'],
      ['<svg><script>alert(1)</script></svg>x', '<p>x</p>'],
      ['<p style="color:red" class="a">styled</p>', '<p>styled</p>'],
      ['<a href="javascript:alert(1)">x</a>', '<p>x</p>'],
      ['<a href="java\tscript:alert(1)">x</a>', '<p>x</p>'],
      ['<a href="&#106;avascript:alert(1)">x</a>', '<p>x</p>'],
      ['<a href="data:text/html,<script>1</script>">x</a>', '<p>x</p>'],
      ['<a href="/relative">x</a>', '<p>x</p>'],
      ['<<script>script>alert(1)<</script>/script>', '<p>&lt;/script&gt;</p>'],
      ['a < b <3', '<p>a &lt; b &lt;3</p>'],
      ['<p title="x"><a href="https://ok.rw" onmouseover="bad">ok</a></p>', '<p><a href="https://ok.rw" target="_blank" rel="noopener noreferrer nofollow">ok</a></p>'],
      ['<p>"x" onerror="y"</p>', '<p>"x" onerror="y"</p>'],
    ];
    for (const [input, want] of cases) assert.equal(sanitizeRichText(input), want, input);
    const out = sanitizeRichText('<a href="https://x.rw/?a=1&b="onclick=1">l</a>');
    assert.doesNotMatch(out, /onclick=1"?>/);
  });

  it('mends structure: unclosed tags, text outside paragraphs, other spellings', () => {
    assert.equal(sanitizeRichText('<p>unclosed <strong>bold'), '<p>unclosed <strong>bold</strong></p>');
    assert.equal(sanitizeRichText('<b>b</b><i>i</i><h1>h</h1><div>d</div>'), '<p><strong>b</strong><em>i</em></p><h2>h</h2><p>d</p>');
    assert.equal(sanitizeRichText('<p>text<ul><li>x</li></ul>more'), '<p>text</p><ul><li>x</li></ul><p>more</p>');
    assert.equal(sanitizeRichText('<li>orphan</li><p>after</p>'), '<ul><li>orphan</li></ul><p>after</p>');
  });

  it('is fast on hostile input', () => {
    const t0 = Date.now();
    sanitizeRichText('<a' + ' x'.repeat(30_000));
    sanitizeRichText('<a ' + '='.repeat(50_000));
    sanitizeRichText('<'.repeat(60_000));
    sanitizeRichText('<p>'.repeat(20_000));
    assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
  });

  it('plain text, excerpts and old posts', () => {
    assert.equal(richTextToPlain('<h2>Hi</h2><p>a<br>b</p><ul><li>x</li></ul>'), 'Hi\n\na\nb\n\n• x');
    const long = richTextExcerpt(sanitizeRichText(`<p>${'word '.repeat(100)}</p>`));
    assert.ok(long.length <= 200 && long.endsWith('…'));
    assert.equal(plainToRichText('Line 1\nLine 2\n\nA <b> & c'), '<p>Line 1<br>Line 2</p><p>A &lt;b&gt; &amp; c</p>');
  });
});

describe('posts as articles: cover, content, one-post pages', () => {
  let t: TestApp;
  let gym: Gym;
  let slug: string;
  let link: string;
  const minutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
  const photo = () => sharp({ create: { width: 1200, height: 800, channels: 3, background: '#fd6b22' } }).jpeg().toBuffer();
  const fetchStatus = async (url: string) => (await fetch(t.api.base.replace(/\/api$/, '') + url)).status;

  before(async () => {
    t = await startApp();
    gym = await registerGym(t.api, `Article Gym ${unique()}`);
    expectStatus(await gym.owner.patch('/tenant', { isListed: true }), 200);
    slug = expectStatus(await gym.owner.get('/page'), 200).slug;
    const m = expectStatus(await gym.owner.post('/members', { fullName: 'Article Reader', phone: phone() }), 201);
    link = expectStatus(await gym.owner.post(`/members/${m.id}/page-link`, {}), 201).url.split('/').pop()!;
  });
  after(() => t.close());

  it('content is cleaned on save; cards get an excerpt and the cover, the page gets the article', async () => {
    const post = expectStatus(
      await gym.owner.post('/page/posts', {
        title: 'New hours',
        content: '<h2>From Monday</h2><p>We open at <strong>5:30</strong>.<script>steal()</script></p><p><a href="https://maps.test/gym">Directions</a></p>',
        publishAt: minutes(-1),
      }),
      201,
    );
    assert.equal(post.content, '<h2>From Monday</h2><p>We open at <strong>5:30</strong>.</p><p><a href="https://maps.test/gym" target="_blank" rel="noopener noreferrer nofollow">Directions</a></p>');
    assert.equal(post.excerpt, 'From Monday We open at 5:30. Directions');
    assert.equal(post.text, 'From Monday\n\nWe open at 5:30.\n\nDirections');
    assert.equal(post.cover, null);

    const withCover = expectStatus(await gym.owner.upload(`/page/posts/${post.id}/cover`, await photo()), 201);
    assert.ok(withCover.cover.url);
    // Cards: no content; the article: everything.
    const card = expectStatus(await t.api.get(`/public/gyms/${slug}/posts`), 200).items.find((x: { id: string }) => x.id === post.id);
    assert.equal(card.content, undefined);
    assert.equal(card.excerpt, post.excerpt);
    assert.equal(await fetchStatus(card.cover.url), 200);
    assert.equal(expectStatus(await t.api.get(`/public/gyms/${slug}`), 200).posts[0].content, undefined);
    const full = expectStatus(await t.api.get(`/public/gyms/${slug}/posts/${post.id}`), 200);
    assert.equal(full.content, post.content);
    // Replacing the cover removes the old file; removing it hides it.
    const old = card.cover.url as string;
    const replaced = expectStatus(await gym.owner.upload(`/page/posts/${post.id}/cover`, await photo()), 201);
    assert.notEqual(replaced.cover.name, withCover.cover.name);
    assert.equal(await fetchStatus(old), 404);
    const none = expectStatus(await gym.owner.del(`/page/posts/${post.id}/cover`), 200);
    assert.equal(none.cover, null);
    assert.equal(await fetchStatus(`/api/public/gyms/${slug}/images/${replaced.cover.name}`), 404);
  });

  it('a draft’s cover is not public; members open members-only articles on their page', async () => {
    const draft = expectStatus(await gym.owner.post('/page/posts', { title: 'Draft', content: '<p>soon</p>' }), 201);
    const c = expectStatus(await gym.owner.upload(`/page/posts/${draft.id}/cover`, await photo()), 201);
    assert.equal(await fetchStatus(`/api/public/gyms/${slug}/images/${c.cover.name}`), 404);

    const members = expectStatus(await gym.owner.post('/page/posts', { title: 'Members only', content: '<p>Secret <em>deal</em></p>', visibility: 'MEMBERS', publishAt: minutes(-1) }), 201);
    expectError(await t.api.get(`/public/gyms/${slug}/posts/${members.id}`), 404, 'NOT_FOUND');
    const portal = t.api.with({ 'X-Member-Link': link });
    const list = expectStatus(await portal.get('/portal/posts'), 200);
    const card = list.find((x: { id: string }) => x.id === members.id);
    assert.equal(card.excerpt, 'Secret deal');
    assert.equal(card.content, undefined);
    assert.equal(expectStatus(await portal.get(`/portal/posts/${members.id}`), 200).content, '<p>Secret <em>deal</em></p>');
    expectError(await portal.get(`/portal/posts/${draft.id}`), 404, 'NOT_FOUND');
  });

  it('old apps sending plain `body` still work; empty content is refused', async () => {
    const p = expectStatus(await gym.owner.post('/page/posts', { title: 'Plain', body: 'Line 1\nLine 2\n\n<b>not bold</b>' }), 201);
    assert.equal(p.content, '<p>Line 1<br>Line 2</p><p>&lt;b&gt;not bold&lt;/b&gt;</p>');
    const u = expectStatus(await gym.owner.patch(`/page/posts/${p.id}`, { body: 'Changed' }), 200);
    assert.equal(u.content, '<p>Changed</p>');
    expectError(await gym.owner.post('/page/posts', { title: 'Empty', content: '<p> </p><script>x</script>' }), 400, 'VALIDATION_FAILED');
    expectError(await gym.owner.post('/page/posts', { title: 'Nothing' }), 400, 'VALIDATION_FAILED');
    expectError(await gym.owner.post('/page/posts', { title: 'Huge', content: `<p>${'x'.repeat(50_001)}</p>` }), 400, 'VALIDATION_FAILED');
    // The staff list shows cards.
    const list = expectStatus(await gym.owner.get('/page/posts'), 200);
    assert.ok(list.items.every((x: { content?: string; excerpt: string }) => x.content === undefined && typeof x.excerpt === 'string'));
  });
});
