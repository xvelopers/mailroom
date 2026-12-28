// Type-only imports from the Worker share these bindings with the dashboard.
// Loading all Worker globals here would override the browser's DOM interfaces.
import type * as Worker from '@cloudflare/workers-types';

declare global {
  type Ai = Worker.Ai;
  type D1Database = Worker.D1Database;
  type D1PreparedStatement = Worker.D1PreparedStatement;
  type ExecutionContext = Worker.ExecutionContext;
  type Fetcher = Worker.Fetcher;
  // Use browser-native stream and header types in the DOM compilation.
  type ForwardableEmailMessage = Omit<Worker.ForwardableEmailMessage, 'raw' | 'forward'> & {
    readonly raw: ReadableStream<Uint8Array>;
    forward(address: string, headers?: Headers): Promise<void>;
  };
  type R2Bucket = Worker.R2Bucket;
  interface Response { json<T>(): Promise<T> }
}
