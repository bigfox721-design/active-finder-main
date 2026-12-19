// Test-only stand-in for @tanstack/react-start/server.

let currentRequest = null;

export function setRequest(request) {
  currentRequest = request;
}

export function getRequest() {
  return currentRequest;
}
