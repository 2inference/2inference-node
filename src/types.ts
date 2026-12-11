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

export interface Word {
  word: string;
  start: number;
  end: number;
}

export interface Transcription {
  request_id: string;
  status: 'completed';
  billing_tier: 'on_demand' | 'queue';
  text: string;
  audio_seconds: number;
  words?: Word[];
}

export interface Ticket {
  request_id: string;
  status: 'queued' | 'running';
  billing_tier: 'queue';
}

export interface ErrorDetail {
  code: string;
  message: string;
  request_id?: string | null;
}

export interface FailedJob {
  request_id: string;
  status: 'failed';
  billing_tier: 'queue';
  error: ErrorDetail;
}

export type Job = Transcription | Ticket | FailedJob;

export interface NativeParams {
  file: Uploadable;
  word_timestamps?: boolean;
  allow_queue_fallback?: boolean;
  stream?: boolean;
}

export interface AudioParams {
  file: Uploadable;
  model?: string;
  response_format?: 'json';
  language?: string;
  temperature?: number;
  stream?: boolean;
}

export type NativeEvent =
  | { event: 'delta'; data: { request_id: string; delta: string } }
  | { event: 'final'; data: Transcription }
  | { event: 'queued'; data: Ticket }
  | { event: 'error'; data: ErrorDetail };

export type AudioEvent =
  | { type: 'transcript.text.delta'; delta: string }
  | { type: 'transcript.text.done'; text: string }
  | { type: 'error'; error: ErrorDetail };
