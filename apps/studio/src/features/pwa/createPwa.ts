/// <reference types="vite-plugin-pwa/client" />
import { createEventListener } from '@solid-primitives/event-listener';
import { createPageVisibility } from '@solid-primitives/page-utilities';
import { makeTimer } from '@solid-primitives/timer';
import { ResultAsync } from 'neverthrow';
import { createEffect, createSignal, getOwner, isDisposed, onSettled } from 'solid-js';
import type { registerSW } from 'virtual:pwa-register';
import type { InstallError } from '../../shared/errors';
import { nativeShell } from '../native-shell';
import { createAppUpdate } from './createAppUpdate';

/**
 * Tracks the browser's one-shot install prompt and the service worker's offline readiness for the standalone app.
 * A new version is downloaded in the background and brought by `createAppUpdate`, without a question. An installed app
 * may stay open for days without navigating, so a visible page also asks the server for a new version when it becomes
 * visible and every `updateCheckMs`. In the Android app the shell takes the place of the service worker.
 * Must be created within a Solid owner; registration starts after mount, in production builds only.
 */
export function createPwa(register: typeof registerSW, page: Parameters<typeof createAppUpdate>[0]) {
  const update = createAppUpdate(page);
  const owner = getOwner()!;
  const [prompt, setPrompt] = createSignal<InstallPromptEvent | undefined>(undefined);
  const [installing, setInstalling] = createSignal(false);
  const [error, setError] = createSignal<InstallError>();
  const bundledOffline = isBundledAndroidApp();
  const shell = bundledOffline ? nativeShell() : undefined;
  const [status, setStatus] = createSignal(
    bundledOffline
      ? 'Ready to work offline.'
      : import.meta.env.PROD
        ? 'Preparing offline access…'
        : 'Offline installation is available in the production build.'
  );
  /** Asks for a new version; unset until there is something to ask. */
  const [source, setSource] = createSignal<{ check: () => void } | undefined>(shell && { check: () => void askShell(shell) });
  const visible = createPageVisibility();
  /** Reports status changes only while the editor is mounted. */
  const report = (message: string) => {
    if (!isDisposed(owner)) {
      setStatus(message);
    }
  };

  createEventListener(window, 'beforeinstallprompt', (event: Event) => {
    if (!isInstallPrompt(event)) {
      return;
    }

    event.preventDefault();
    setPrompt(event);
  });
  createEventListener(window, 'appinstalled', () => setPrompt(undefined));
  createEffect(
    () => (visible() ? source() : undefined),
    (current) => {
      if (!current) {
        return;
      }

      current.check();
      return makeTimer(current.check, updateCheckMs, setInterval);
    }
  );
  onSettled(() => {
    if (!import.meta.env.PROD || bundledOffline) {
      return;
    }

    if (!('serviceWorker' in navigator) || !window.isSecureContext) {
      setStatus('Offline installation requires a supported browser and HTTPS.');
      return;
    }

    register({
      immediate: true,
      onRegisteredSW: (_url, registered) => {
        if (!registered || isDisposed(owner)) {
          return;
        }

        // A found update is reported through `onNeedRefresh`. Offline is fine.
        setSource({ check: () => void registered.update().catch(() => {}) });
        update.follow(registered);
        if (registered.active && !registered.waiting && !registered.installing) {
          report('Ready to work offline.');
        }
      },
      onOfflineReady: () => report('Ready to work offline.'),
      onNeedRefresh: () => report(downloaded),
      // Without this the plugin reloads the page before the drawing is handed over.
      onNeedReload: () => void update.restart(),
      onRegisterError: () => report('Offline setup failed. Reopen Taper online to retry.')
    });
  });

  return {
    /** The browser offered installation and the prompt has not been used. */
    canInstall: () => Boolean(prompt()),
    /**
     * Running in a Safari tab on iPhone or iPad, which has no install prompt and may erase the site's saved drawings
     * after seven days without a visit. An app added to the Home Screen keeps them, but has its own separate storage.
     */
    homeScreenHint: isIosBrowserTab(),
    installing,
    /** Whether Taper has just updated itself, until the page is touched. */
    updated: update.updated,
    /** Offline readiness and update status for the drawing menu. */
    status,
    /** The latest refused install prompt; cleared by the next attempt. */
    error,
    /** Must run directly from a click to retain browser user activation. A prompt can be used only once. */
    async install() {
      if (isDisposed(owner)) {
        return;
      }

      let taken: InstallPromptEvent | undefined;
      setPrompt((current) => {
        taken = current;
        return undefined;
      });
      if (!taken) {
        return;
      }

      const event = taken;
      setInstalling(true);
      setError(undefined);
      const result = await ResultAsync.fromThrowable(
        () => event.prompt(),
        (cause): InstallError => ({
          kind: 'install',
          message: 'Installation could not start. Use your browser’s Install app menu.',
          cause
        })
      )();
      if (isDisposed(owner)) {
        return;
      }

      setInstalling(false);
      if (result.isErr()) {
        setError(result.error);
      }
    }
  };

  /** Lets the Android app download a new version. Without a connection, or in an app that cannot, the page stays. */
  async function askShell(client: NonNullable<typeof shell>) {
    const answer = await client.request('updateEditor', {});
    if (!isDisposed(owner) && answer.isOk() && answer.value.ready) {
      report(downloaded);
      update.bring();
    }
  }
}

const downloaded = 'A new version is downloaded. Taper changes to it once you leave it for a moment.';

/** How often a visible app checks for a new version. */
const updateCheckMs = 60 * 60 * 1000;

/** Whether the page is served locally by the Android app via `WebViewAssetLoader`. */
function isBundledAndroidApp() {
  return typeof window !== 'undefined' && window.location.hostname === 'appassets.androidplatform.net';
}

/** iOS and iPadOS WebKit expose `navigator.standalone`: false in a browser tab, true in a Home Screen app. */
function isIosBrowserTab() {
  return (navigator as Navigator & { standalone?: boolean }).standalone === false;
}

/** Chromium supplies this event; browsers without it retain their own Add to Home Screen UI. */
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

function isInstallPrompt(event: Event): event is InstallPromptEvent {
  return 'prompt' in event && typeof event.prompt === 'function';
}
