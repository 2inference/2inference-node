import assert from 'node:assert/strict';
import test from 'node:test';
import ToInference, { APIError } from '../dist/index.js';

function client(handler) {
  return new ToInference({
    apiKey: 'test',
    endUserId: 'customer',
    fetch: async (url, init) => {
      const request = new Request(url, init);
      assert.equal(request.headers.get('authorization'), 'Bearer test');
      assert.equal(request.headers.get('x-end-user-id'), 'customer');
      return handler(request);
    },
  });
}

test('ASR owns transcription and job operations, including compatibility aliases', async () => {
  const paths = [];
  const sdk = client(async (request) => {
    const url = new URL(request.url);
    paths.push(url.pathname + url.search);
    if (request.method === 'POST') assert.equal(await (await request.formData()).get('file').text(), 'wave');
    return Response.json({ text: 'Hello' });
  });
  const params = { file: Buffer.from('wave') };
  const id = '00112233-4455-4677-8899-aabbccddeeff';
  assert.equal((await sdk.asr.transcribe(params)).text, 'Hello');
  await sdk.asr.jobs.create(params);
  await sdk.asr.jobs.retrieve(id, { wait_seconds: 30 });
  await sdk.asr.transcribeOpenAI(params);
  assert.deepEqual(paths, ['/v1/transcriptions', '/v1/jobs', '/v1/jobs/' + id + '?wait_seconds=30', '/v1/audio/transcriptions']);
  assert.equal(sdk.jobs, sdk.asr.jobs);
  assert.equal(sdk.transcriptions.create, sdk.asr.transcribe);
  assert.equal(sdk.audio.transcriptions.create, sdk.asr.transcribeOpenAI);
});

test('common transport supports structured input, multipart and binary output', async () => {
  const sdk = client(async (request) => {
    if (request.url.endsWith('/vector')) {
      assert.deepEqual(await request.json(), { input: [1, 2] });
      return Response.json([0.1, 0.2]);
    }
    const form = await request.formData();
    assert.equal(await form.get('mask').text(), 'mask');
    assert.equal(await form.get('image').text(), 'image');
    return new Response(new Uint8Array([0, 255]));
  });
  const result = await sdk.request('POST', '/test/vector', { json: { input: [1, 2] } });
  assert.deepEqual(await result.json(), [0.1, 0.2]);
  const body = new FormData();
  body.append('mask', new Blob(['mask']));
  body.append('image', new Blob(['image']));
  const response = await sdk.request('POST', '/test/image', { body });
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([0, 255]));
});

test('invalid request options and external URLs fail before fetch', async () => {
  const sdk = client(() => assert.fail('Unexpected network request'));
  for (const path of ['https://example.org/', '//example.org/', '/\\example.org/']) {
    await assert.rejects(sdk.request('GET', path), TypeError);
  }
  await assert.rejects(sdk.request('POST', '/test', { json: {}, body: 'x' }), TypeError);
  const failing = client(() => Response.json({ code: 'bad_input' }, { status: 422 }));
  await assert.rejects(failing.request('GET', '/test'), APIError);
});
