// Only loaded by the isolated integration server.
const originalFetch = globalThis.fetch;
globalThis.fetch = function fixtureProviderFetch(input, init) {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "api-m.sandbox.paypal.com" || url.hostname === "api-m.paypal.com") {
    const target = "http://127.0.0.1:54321/__paypal" + url.pathname + url.search;
    return originalFetch(input instanceof Request ? new Request(target, input) : target, init);
  }
  if (url.hostname === "api.github.com") {
    const target = "http://127.0.0.1:54321/__github" + url.pathname + url.search;
    return originalFetch(input instanceof Request ? new Request(target, input) : target, init);
  }
  return originalFetch(input, init);
};
