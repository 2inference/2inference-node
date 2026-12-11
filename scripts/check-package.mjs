import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const artifact = resolve(process.argv[2]);
const cwd = mkdtempSync(join(tmpdir(), 'toinference-consumer-'));
const run = (...args) => execFileSync(process.execPath, args, { cwd, stdio: 'inherit' });
try {
  writeFileSync(join(cwd, 'package.json'), '{"private":true,"type":"module"}');
  run(
    process.env.npm_execpath,
    'install',
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    artifact,
  );
  run(
    '--input-type=module',
    '-e',
    "import Client, {ToInference} from '2inference'; if (Client !== ToInference) process.exit(1); new Client({apiKey:'test'})",
  );
  run(
    '--input-type=commonjs',
    '-e',
    "const {ToInference} = require('2inference'); new ToInference({apiKey:'test'})",
  );
  writeFileSync(
    join(cwd, 'consumer.ts'),
    `
    import ToInference, { type NativeEvent, type Transcription, type AudioEvent } from '2inference';
    const client = new ToInference({apiKey:'test'});
    async function example(file: string) {
      const result: Transcription = await client.transcriptions.create({file});
      const text: string = result.text;
      const native: AsyncIterable<NativeEvent> = await client.transcriptions.create({file,stream:true});
      const audio: AsyncIterable<AudioEvent> = await client.audio.transcriptions.create({file,stream:true});
      const fallback = await client.transcriptions.create({file,allow_queue_fallback:true});
      if (fallback.status === 'completed') console.log(fallback.text);
      else console.log(fallback.request_id);
      return {text,native,audio};
    }
  `,
  );
  run(
    require.resolve('typescript/bin/tsc'),
    '--noEmit',
    '--strict',
    '--module',
    'NodeNext',
    '--target',
    'ES2023',
    '--lib',
    'ES2023,DOM,DOM.Iterable,DOM.AsyncIterable',
    '--typeRoots',
    resolve('node_modules/@types'),
    'consumer.ts',
  );
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
