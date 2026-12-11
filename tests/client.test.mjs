import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import ToInference, { ToInference as NamedClient, APIError, ProtocolError } from '2inference';

const id = '00112233-4455-4677-8899-aabbccddeeff';
const final = {
  request_id: id,
  status: 'completed',
  billing_tier: 'on_demand',
  audio_seconds: 1,
  text: 'Привет мир',
};
const ticket = { request_id: id, status: 'queued', billing_tier: 'queue' };
const json = (body, status = 200) => Response.json(body, { status });
const client = (handler) => new ToInference({ apiKey: 'key', endUserId: 'customer', fetch: handler });
const collect = async (iterable) => {
  const items = [];
  for await (const item of iterable) items.push(item);
  return items;
};

test('ESM default and named imports refer to the same client', () => assert.equal(ToInference, NamedClient));

test('native upload forms, file types and server options', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'toinference-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const path = join(temp, 'speech.wav');
  await writeFile(path, 'wave');
  const inputs = [
    [path, 'speech.wav'],
    [new File(['wave'], 'sound.wav'), 'sound.wav'],
    [new Blob(['wave']), 'audio'],
    [Buffer.from('wave'), 'audio'],
    [createReadStream(path), 'speech.wav'],
  ];
  for (const [file, name] of inputs) {
    const sdk = client(async (url, init) => {
      const req = new Request(url, init);
      assert.equal(req.url, 'https://api.2inference.com/v1/transcriptions');
      assert.equal(req.headers.get('authorization'), 'Bearer key');
      assert.equal(req.headers.get('x-end-user-id'), 'customer');
      const data = await req.formData();
      assert.equal([...data.keys()].at(-1), 'file');
      assert.equal(data.get('file').name, name);
      assert.equal(await data.get('file').text(), 'wave');
      assert.equal(data.get('output'), 'json');
      assert.equal(data.get('word_timestamps'), 'true');
      return json(final);
    });
    assert.deepEqual(await sdk.transcriptions.create({ file, word_timestamps: true }), final);
  }
});

test('queue, polling, health and OpenAI JSON', async () => {
  const sdk = client(async (url, init) => {
    const req = new Request(url, init);
    const { pathname, search } = new URL(url);
    if (pathname === '/health') return new Response(null, { status: 204 });
    if (pathname === '/v1/jobs') {
      assert.equal((await req.formData()).get('word_timestamps'), 'false');
      return json(ticket, 202);
    }
    if (pathname.startsWith('/v1/jobs/')) {
      assert.equal(pathname, '/v1/jobs/' + id);
      assert.equal(search, '?wait_seconds=30');
      return json({ ...final, billing_tier: 'queue' });
    }
    assert.equal(pathname, '/v1/audio/transcriptions');
    const data = await req.formData();
    assert.equal(data.get('model'), 'gigaam-v4');
    assert.equal(data.get('temperature'), '0');
    assert.equal(data.get('language'), 'ru');
    assert.equal(data.get('response_format'), 'json');
    return json({ text: 'OK' });
  });
  assert.equal(await sdk.health(), true);
  assert.deepEqual(await sdk.jobs.create({ file: new Blob(['wav']), word_timestamps: false }), ticket);
  assert.equal((await sdk.jobs.retrieve(id, { wait_seconds: 30 })).status, 'completed');
  await assert.rejects(sdk.jobs.retrieve(id, { wait_seconds: 31 }), RangeError);
  await assert.rejects(sdk.jobs.retrieve('../health'), TypeError);
  assert.deepEqual(
    await sdk.audio.transcriptions.create({
      file: new Blob(),
      language: 'ru',
      temperature: 0,
      response_format: 'json',
    }),
    { text: 'OK' },
  );
});

function wire(text) {
  // One byte per chunk splits UTF-8 code points and CRLF across reads.
  const bytes = new TextEncoder().encode(text);
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
  );
}

test('SSE delta assembly and queue fallback', async () => {
  const payload =
    ': heartbeat\r\n\r\n' +
    ['Привет', ' мир']
      .map(
        (delta) =>
          'event: delta\r\ndata: {\r\ndata: "request_id":"' +
          id +
          '","delta":' +
          JSON.stringify(delta) +
          '}\r\n\r\n',
      )
      .join('') +
    'event: final\r\ndata: ' +
    JSON.stringify(final) +
    '\r\n\r\n';
  const params = { file: new Blob(), stream: true, allow_queue_fallback: true };
  const stream = await client(() => wire(payload)).transcriptions.create(params);
  const items = await collect(stream);
  assert.deepEqual(
    items.map((item) => item.event),
    ['delta', 'delta', 'final'],
  );
  assert.equal(
    items
      .slice(0, -1)
      .map((item) => item.data.delta)
      .join(''),
    items.at(-1).data.text,
  );
  await assert.rejects(collect(stream), ProtocolError);
  const queued = await client(() => json(ticket, 202)).transcriptions.create(params);
  assert.deepEqual(await collect(queued), [{ event: 'queued', data: ticket }]);
});

test('OpenAI SSE and errors before and after response headers', async () => {
  const params = { file: new Blob(), stream: true };
  const input = [
    { type: 'transcript.text.delta', delta: 'Hi' },
    { type: 'transcript.text.done', text: 'Hi' },
  ];
  const sdk = client(() => wire(input.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('')));
  assert.deepEqual(await collect(await sdk.audio.transcriptions.create(params)), input);
  const err = { code: 'invalid_audio', message: 'Invalid audio' };
  const terminal = await client(() =>
    wire('event: error\ndata: ' + JSON.stringify(err) + '\n\n'),
  ).transcriptions.create(params);
  assert.deepEqual(await collect(terminal), [{ event: 'error', data: err }]);
  for (const body of [err, { error: err }]) {
    const failing = client(() =>
      Response.json(body, { status: 429, headers: { 'Retry-After': '5', 'X-Request-Id': id } }),
    );
    await assert.rejects(
      failing.transcriptions.create(params),
      (e) =>
        e instanceof APIError &&
        e.code === err.code &&
        e.status === 429 &&
        e.request_id === id &&
        e.headers.get('retry-after') === '5',
    );
  }
  for (const data of [': heartbeat\n\n', 'event: delta\ndata: invalid\n\n']) {
    await assert.rejects(
      collect(await client(() => wire(data)).transcriptions.create(params)),
      ProtocolError,
    );
  }
});

test('network SSE is incremental and a break closes the open HTTP response', { timeout: 8000 }, async (t) => {
  let finish;
  const closed = new Promise((resolve) => {
    finish = resolve;
  });
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* drain multipart body */
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.once('close', finish);
    res.write('event: delta\ndata: ' + JSON.stringify({ request_id: id, delta: 'first' }) + '\n\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const sdk = new ToInference({
    baseURL: 'http://127.0.0.1:' + server.address().port,
    apiKey: 'test',
    timeout: 4500,
  });
  const stream = await sdk.transcriptions.create({ file: Buffer.from('wav'), stream: true });
  for await (const item of stream) {
    assert.equal(item.data.delta, 'first');
    break;
  }
  await closed;
  assert.equal(stream.controller.signal.aborted, true);
});

test('caller cancellation reaches fetch', async () => {
  const stop = new AbortController();
  stop.abort(new Error('user cancelled'));
  const sdk = client((_url, init) => {
    init.signal.throwIfAborted();
    throw Error('expected cancellation');
  });
  await assert.rejects(sdk.health({ signal: stop.signal }), /user cancelled/);
});
