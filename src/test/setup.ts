import "@testing-library/jest-dom";

// Polyfill para AbortSignal.throwIfAborted em ambientes JSDOM
if (typeof AbortSignal !== "undefined" && !(AbortSignal.prototype as any).throwIfAborted) {
  (AbortSignal.prototype as any).throwIfAborted = function () {
    if (this.aborted) {
      const err = new Error("This operation was aborted");
      err.name = "AbortError";
      throw err;
    }
  };
}

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});

// Node recente traz um localStorage próprio, vazio, que esconde o do jsdom.
if (!window.localStorage) {
  const store = new Map<string, string>();
  const storage = {
    get length() { return store.size; },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => void store.delete(key),
    setItem: (key: string, value: string) => void store.set(key, String(value)),
  };
  for (const target of [window, globalThis]) {
    Object.defineProperty(target, "localStorage", { value: storage, configurable: true });
  }
}
