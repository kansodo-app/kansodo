import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

if (typeof document !== 'undefined') {
  // Use jsdom's browser storage instead of Node's process-wide storage globals.
  beforeEach(() => {
    jsdom.window.localStorage.clear();
    jsdom.window.sessionStorage.clear();
    vi.stubGlobal('localStorage', jsdom.window.localStorage);
    vi.stubGlobal('sessionStorage', jsdom.window.sessionStorage);
  });

  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true,
    value: function () {
      this.setAttribute('open', '');
    },
  });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', {
    configurable: true,
    value: function () {
      this.removeAttribute('open');
    },
  });
}

// Let each test control when an in-flight operation settles.
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((fulfill, fail) => {
    resolve = fulfill;
    reject = fail;
  });
  return { promise, resolve, reject };
}
