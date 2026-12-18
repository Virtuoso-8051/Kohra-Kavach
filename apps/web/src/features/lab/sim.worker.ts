/** Fog Lab simulation worker: runs both deterministic simulations off the UI thread. */
import type { WorkerRequest } from './protocol';
import { createRunner } from './simRunner';

const ctx = self as unknown as {
  postMessage(message: unknown, transfer: Transferable[]): void;
  addEventListener(type: 'message', fn: (e: MessageEvent<WorkerRequest>) => void): void;
};
const handle = createRunner((message, transfer) => ctx.postMessage(message, transfer ?? []));
ctx.addEventListener('message', (e: MessageEvent<WorkerRequest>) => handle(e.data));
