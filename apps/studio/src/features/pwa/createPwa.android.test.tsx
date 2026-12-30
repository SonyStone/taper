// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://appassets.androidplatform.net/index.html" }
import { createRoot, flush } from 'solid-js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let dispose: (() => void) | undefined;
let answer: (id: number) => object;
let requests: string[];

beforeEach(() => {
  requests = [];
  vi.resetModules();
  vi.stubEnv('PROD', true);
  let listener!: (event: MessageEvent) => void;
  vi.stubGlobal('paintShell', {
    postMessage(text: string) {
      const { id, method } = JSON.parse(text);
      requests.push(method);
      queueMicrotask(() => listener(new MessageEvent('message', {
        data: JSON.stringify({ kind: 'response', id, ...answer(id) })
      })));
    },
    addEventListener: (_type: string, next: typeof listener) => { listener = next; }
  });
});
afterEach(() => {
  dispose?.();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('asks the Android app for a new version instead of a service worker, and reloads for it', async () => {
  answer = () => ({ result: { ready: true } });
  const { register, handOver, reload, pwa } = await mount();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
  expect(requests).toEqual(['updateEditor']);
  expect(handOver).toHaveBeenCalledOnce();
  expect(register).not.toHaveBeenCalled();
  expect(pwa.status()).toContain('A new version is downloaded');
});

it.each([
  ['has nothing newer', { result: { ready: false } }],
  ['has no connection', { error: { code: 'failed', message: 'offline' } }],
  ['is too old to update the editor', { error: { code: 'unknown-method', message: 'updateEditor' } }]
])('stays as it is when the app %s', async (_case, response) => {
  answer = () => response;
  const { reload, pwa } = await mount();
  await new Promise((resolve) => setTimeout(resolve));
  flush();
  expect(requests).toEqual(['updateEditor']);
  expect(reload).not.toHaveBeenCalled();
  expect(pwa.status()).toBe('Ready to work offline.');
});

async function mount() {
  const { createPwa } = await import('./createPwa');
  const register = vi.fn();
  const handOver = vi.fn(async () => undefined);
  const reload = vi.fn();
  const pwa = createRoot((end) => {
    dispose = end;
    return createPwa(register, { holding: () => false, handOver, reload });
  });
  flush();
  return { register, handOver, reload, pwa };
}
