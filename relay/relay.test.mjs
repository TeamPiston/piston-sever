import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, test } from 'node:test';
import { createRelay } from './relay.mjs';

const KEY = 'test-relay-key-0123456789';
let printer;
let relay;
let relayUrl;
const seen = [];

before(async () => {
  printer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"result":"ok"}');
    });
  });
  await new Promise((r) => printer.listen(0, '127.0.0.1', r));
  relay = createRelay({
    printerUrl: `http://127.0.0.1:${printer.address().port}`,
    relayKey: KEY,
  });
  await new Promise((r) => relay.listen(0, '127.0.0.1', r));
  relayUrl = `http://127.0.0.1:${relay.address().port}`;
});

after(() => {
  relay.close();
  printer.close();
});

test('키가 없거나 틀리면 401이고 프린터로 넘기지 않는다', async () => {
  assert.equal((await fetch(`${relayUrl}/printer/info`)).status, 401);
  const wrong = await fetch(`${relayUrl}/printer/info`, {
    headers: { 'X-Api-Key': 'x'.repeat(KEY.length) },
  });
  assert.equal(wrong.status, 401);
  assert.equal(seen.length, 0);
});

test('키가 맞으면 경로·메서드·본문을 그대로 넘기고 키는 떼어낸다', async () => {
  const res = await fetch(`${relayUrl}/printer/print/start?x=1`, {
    method: 'POST',
    headers: { 'X-Api-Key': KEY, 'content-type': 'application/json' },
    body: '{"filename":"a.gcode"}',
  });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '{"result":"ok"}');
  const [req] = seen;
  assert.equal(req.method, 'POST');
  assert.equal(req.url, '/printer/print/start?x=1');
  assert.equal(req.body, '{"filename":"a.gcode"}');
  assert.equal(req.headers['x-api-key'], undefined);
});
