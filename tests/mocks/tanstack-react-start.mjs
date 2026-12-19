// Test-only stand-in for @tanstack/react-start.
// It preserves the builder shape used by the server functions and exposes an
// `__invoke` helper so tests can run the real handler without HTTP or runtime
// middleware plumbing.

export function createServerFn(options = {}) {
  const builder = {
    options,
    __validator: null,
    __handler: null,
    middleware() {
      return builder;
    },
    inputValidator(validator) {
      builder.__validator = validator;
      return builder;
    },
    handler(handler) {
      builder.__handler = handler;
      return builder;
    },
    async __invoke({ data, context } = {}) {
      const parsed = builder.__validator ? builder.__validator(data) : data;
      if (!builder.__handler) throw new Error("Test server function has no handler");
      return builder.__handler({ data: parsed, context });
    },
  };
  return builder;
}

export function createMiddleware(options = {}) {
  const middleware = {
    options,
    __middleware: null,
    server(handler) {
      middleware.__middleware = handler;
      return middleware;
    },
  };
  return middleware;
}
