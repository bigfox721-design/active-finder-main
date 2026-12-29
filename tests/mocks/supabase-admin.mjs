// Test-only stand-in for the service-role Supabase client.
// The real module exposes a lazy Proxy. Tests swap the backing client before
// invoking a server function, so no environment variables or network calls are
// required.

let client = null;

export const adminMock = {
  setClient(nextClient) {
    client = nextClient;
  },
  getClient() {
    return client;
  },
};

export const supabaseAdmin = new Proxy(
  {},
  {
    get(_target, property) {
      if (!client) {
        throw new Error("Test admin client is not configured");
      }
      const value = client[property];
      return typeof value === "function" ? value.bind(client) : value;
    },
  },
);
