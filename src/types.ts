import type { ReadStream } from 'node:fs';

/** Paths and fs.ReadStream inputs are uploaded incrementally. */
export type Uploadable = string | Blob | Uint8Array | ReadStream;

export interface ClientOptions {
  apiKey?: string;
  baseURL?: string;
  endUserId?: string;
  /** Deadline for upload and response in milliseconds. Defaults to one hour. */
  timeout?: number;
  fetch?: typeof globalThis.fetch;
}

export interface RequestOptions {
  signal?: AbortSignal;
  timeout?: number;
}

export interface ErrorDetail {
  code: string;
  message: string;
  request_id?: string | null;
}

/** Use JSON, a FormData upload, or a binary body. Read the result as a Fetch Response. */
export type InferenceRequest = RequestOptions & { headers?: HeadersInit } & (
  | { json: unknown; body?: never }
  | { body?: BodyInit; json?: never }
);
