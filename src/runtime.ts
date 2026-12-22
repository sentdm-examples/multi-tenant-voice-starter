import { createRuntime, type Runtime } from './bootstrap';

const globalStore = globalThis as typeof globalThis & { __voiceRuntime?: Promise<Runtime> };

export function getRuntime(): Promise<Runtime> {
  globalStore.__voiceRuntime ??= createRuntime().catch((err) => {
    globalStore.__voiceRuntime = undefined;
    throw err;
  });
  return globalStore.__voiceRuntime;
}
