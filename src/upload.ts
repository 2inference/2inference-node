import { openAsBlob, ReadStream } from 'node:fs';
import { basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Uploadable } from './types.js';

type Fields = Record<string, string | boolean | number | undefined>;
type UploadInit = RequestInit & { duplex?: 'half' };

export async function multipart(file: Uploadable, fallbackName: string, fields: Fields): Promise<UploadInit> {
  const values = Object.entries(fields).filter(([, value]) => value !== undefined);
  if (file instanceof ReadStream) {
    // FormData accepts Blobs, but cannot append an existing Node stream.
    // Preserve the supplied stream's position/range and apply fetch backpressure.
    const boundary = '2inference-' + randomUUID();
    const filename = basename(file.path?.toString() || fallbackName).replace(/[\r\n"\\]/g, '_');
    async function* parts(source: ReadStream) {
      try {
        for (const [name, value] of values) {
          yield Buffer.from(
            `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
          );
        }
        yield Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        );
        yield* source;
        yield Buffer.from(`\r\n--${boundary}--\r\n`);
      } finally {
        source.destroy();
      }
    }
    const body = Readable.toWeb(Readable.from(parts(file))) as ReadableStream<Uint8Array>;
    return { body, duplex: 'half', headers: { 'Content-Type': `multipart/form-data; boundary=${boundary}` } };
  }
  const form = new FormData();
  for (const [key, value] of values) form.append(key, String(value));
  if (typeof file === 'string') form.append('file', await openAsBlob(file), basename(file));
  else if (file instanceof Blob) form.append('file', file, file instanceof File ? file.name : fallbackName);
  else form.append('file', new Blob([new Uint8Array(file)]), fallbackName);
  return { body: form };
}
