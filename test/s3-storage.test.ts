import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import sharp from 'sharp';
import { expectStatus, registerGym, startApp, type Gym, type TestApp } from './harness';
import { S3FileStore } from '../src/files/file-store';
import { StorageService } from '../src/files/storage.service';

/** A tiny stand-in for S3 (path-style: /bucket/key): PUT, GET, HEAD, DELETE. */
function fakeS3() {
  const objects = new Map<string, { body: Buffer; type: string; headers: Record<string, string | string[] | undefined> }>();
  const server: Server = createServer((req, res) => {
    const key = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      if (!String(req.headers.authorization ?? '').startsWith('AWS4-HMAC-SHA256')) {
        res.writeHead(403).end();
        return;
      }
      if (req.method === 'PUT') {
        let body = Buffer.concat(chunks);
        // The SDK may send the body in aws-chunked framing ("<hex size>;…\r\n<data>\r\n…0\r\n").
        if (String(req.headers['content-encoding'] ?? '').includes('aws-chunked')) {
          const parts: Buffer[] = [];
          let i = 0;
          for (;;) {
            const eol = body.indexOf('\r\n', i);
            const size = parseInt(body.subarray(i, eol).toString().split(';')[0], 16);
            if (!size) break;
            parts.push(body.subarray(eol + 2, eol + 2 + size));
            i = eol + 2 + size + 2;
          }
          body = Buffer.concat(parts);
        }
        objects.set(key, { body, type: String(req.headers['content-type']), headers: req.headers });
        res.writeHead(200, { ETag: '"x"' }).end();
      } else if (req.method === 'GET' || req.method === 'HEAD') {
        const o = objects.get(key);
        if (!o) {
          res.writeHead(404, { 'Content-Type': 'application/xml' }).end(req.method === 'GET' ? '<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>' : undefined);
          return;
        }
        res.writeHead(200, { 'Content-Type': o.type, 'Content-Length': o.body.length }).end(req.method === 'GET' ? o.body : undefined);
      } else if (req.method === 'DELETE') {
        objects.delete(key);
        res.writeHead(204).end();
      } else res.writeHead(405).end();
    });
  });
  return { server, objects };
}

describe('images in S3 (a private bucket behind the API)', () => {
  let t: TestApp;
  let gym: Gym;
  const s3 = fakeS3();
  let store: S3FileStore;

  before(async () => {
    await new Promise<void>((r) => s3.server.listen(0, '127.0.0.1', r));
    const port = (s3.server.address() as { port: number }).port;
    store = new S3FileStore({ bucket: 'gympin-test', prefix: 'test/', region: 'eu-west-1', endpoint: `http://127.0.0.1:${port}`, credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'secret' } });
    t = await startApp();
    (t.app.get(StorageService) as { store: unknown }).store = store;
    gym = await registerGym(t.api);
  });
  after(async () => {
    await t.close();
    await new Promise((r) => s3.server.close(r));
  });

  it('put, get, a missing file, delete', async () => {
    await store.put('11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222.webp', Buffer.from('hello'), 'image/webp');
    const o = s3.objects.get('/gympin-test/test/11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222.webp');
    assert.ok(o, 'stored under bucket + prefix');
    assert.equal(o.body.toString(), 'hello');
    assert.equal(o.type, 'image/webp');
    assert.equal(o.headers['x-amz-server-side-encryption'], 'AES256');
    assert.equal((await store.get('11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222.webp'))?.toString(), 'hello');
    assert.equal(await store.get('11111111-1111-1111-1111-111111111111/33333333-3333-3333-3333-333333333333.webp'), null);
    await store.delete('11111111-1111-1111-1111-111111111111/22222222-2222-2222-2222-222222222222.webp');
    assert.equal(s3.objects.size, 0);
  });

  it('the app uploads to the bucket and serves the file itself; replacing deletes the old one', async () => {
    const png = await sharp({ create: { width: 600, height: 600, channels: 3, background: '#0f766e' } }).png().toBuffer();
    expectStatus(await gym.owner.upload('/tenant/logo', png), 201);
    const row = await t.prisma.system.tenant.findUniqueOrThrow({ where: { id: gym.tenantId }, select: { logoPath: true } });
    const key = `/gympin-test/test/${row.logoPath}`;
    assert.ok(s3.objects.has(key), 'logo is in the bucket');
    const read = await t.app.get(StorageService).read(gym.tenantId, row.logoPath!.split('/')[1]);
    assert.ok(read && read.equals(s3.objects.get(key)!.body));
    expectStatus(await gym.owner.upload('/tenant/logo', png), 201);
    assert.ok(!s3.objects.has(key), 'old logo removed from the bucket');
  });

  it('S3 down: a clear "try again" error, nothing saved', async () => {
    const down = new S3FileStore({ bucket: 'b', region: 'eu-west-1', endpoint: 'http://127.0.0.1:9', credentials: { accessKeyId: 'a', secretAccessKey: 'b' } });
    const svc = t.app.get(StorageService) as { store: unknown };
    svc.store = down;
    try {
      const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#000' } }).png().toBuffer();
      const r = await gym.owner.upload('/tenant/logo', png);
      assert.equal(r.status, 503);
      assert.equal(r.body.code, 'UPLOAD_FAILED');
    } finally {
      svc.store = store;
    }
  });
});
