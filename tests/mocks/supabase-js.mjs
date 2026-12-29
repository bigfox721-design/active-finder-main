// Test-only stand-in for @supabase/supabase-js. Only the auth claim lookup
// used by the shared auth middleware is needed by these tests.

let claimsResult = { data: { claims: { sub: "mock-user" } }, error: null };

export function setClaims(result) {
  claimsResult = result;
}

export function createClient() {
  return {
    auth: {
      async getClaims() {
        return claimsResult;
      },
    },
  };
}
