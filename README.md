# 2inference Node.js SDK

Recognize speech from audio or video with JavaScript or TypeScript on Node.js 22.12+. The SDK uses the built-in Fetch API. All requests return promises. Streamed transcriptions are async iterables.

## Install

Until the first npm release, download the **npm-package** artifact from a successful [main build](https://github.com/2inference/2inference-node/actions/workflows/release.yml?query=branch%3Amain), unzip it and install the tarball:

```sh
npm install ./2inference-0.1.0.tgz
```

After publication use `npm install 2inference`. Set `TOINFERENCE_API_KEY` in your server environment or pass `apiKey` to the constructor. The existing `API_KEY` environment variable is also supported.

## Transcribe a file

```ts
import ToInference from '2inference';

const client = new ToInference();
const result = await client.transcriptions.create({
  file: './speech.wav',
  word_timestamps: true,
});
console.log(result.text);
for (const word of result.words ?? []) {
  console.log(word.start, word.end, word.word);
}
```

CommonJS applications can use `const { ToInference } = require('2inference')`. Pass a path or `fs.createReadStream()` to upload long recordings incrementally. In-memory inputs can be a `File`, `Blob`, `Buffer` or `Uint8Array`.

## Stream the transcript

```ts
const stream = await client.transcriptions.create({
  file: './speech.wav',
  stream: true,
});
for await (const event of stream) {
  if (event.event === 'delta') process.stdout.write(event.data.delta);
  if (event.event === 'error') throw Error(event.data.message);
}
```

Each delta includes the original spacing. The terminal `final` event contains the full result. To stop reading, break out of the loop or call `stream.controller.abort()`. Pass an `AbortSignal` or a timeout in milliseconds as the final request options argument.

## OpenAI-compatible endpoint

```ts
import { createReadStream } from 'node:fs';

const stream = await client.audio.transcriptions.create({
  model: 'gigaam-v4',
  file: createReadStream('./speech.wav'),
  stream: true,
});
for await (const event of stream) {
  if (event.type === 'transcript.text.delta') process.stdout.write(event.delta);
  if (event.type === 'error') throw Error(event.error.message);
}
```

With `stream: false`, this method returns an object with a `text` field. The native `transcriptions.create` method also supports word timestamps and optional queue fallback.

## Queue and polling

```ts
const ticket = await client.jobs.create({ file: './speech.wav' });
for (;;) {
  const job = await client.jobs.retrieve(ticket.request_id, { wait_seconds: 30 });
  if (job.status === 'failed') throw Error(job.error.message);
  if (job.status === 'completed') {
    console.log(job.text);
    break;
  }
}
```

Use `wait_seconds: 0` for short polling. With `allow_queue_fallback: true`, a busy native on-demand endpoint can return a ticket. In SSE mode the SDK emits one `queued` event with the ticket in `event.data`.

## Configuration and errors

`await client.health()` returns `true` for HTTP 204. The constructor accepts `apiKey`, `baseURL`, `endUserId`, `timeout` and a custom `fetch`. Set `endUserId` to send your reseller's user identifier in the `X-End-User-Id` header.

HTTP failures throw `APIError`, with `status`, `code`, `request_id` and response `headers`, including `Retry-After` when supplied. Stream protocol errors throw `ProtocolError`. Network errors and aborts propagate from fetch. Each call issues one HTTP request, so retries of billable uploads are an explicit application decision.

[API reference](https://2inference.com/docs) · [Документация на русском](https://2inference.com/ru/docs)

## Development and releases

```sh
npm ci
npm test
npm pack
npm run check:package -- ./2inference-0.1.0.tgz
```

Open a pull request from a feature branch into `main`. CI tests the SDK on Node 22, 24 and 26, packs it, installs the resulting tarball into an empty consumer project, and checks ESM, CommonJS and TypeScript imports. Bump the package and lockfile version for each new npm release.

For automatic publishing, authorize GitHub Actions for the npm package `2inference`, repository `2inference/2inference-node`, workflow `release.yml`, environment `npm`, using [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/). Then set the GitHub repository variable `NPM_PUBLISH_ENABLED=true`. Pushes to `main` publish the tested tarball using OIDC. To publish an existing commit, run the workflow manually on `main`. Builds and artifact downloads work before publishing is enabled.
