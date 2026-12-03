import assert from "node:assert/strict";
import test from "node:test";
import { AuthManager } from "../src/auth.js";

function responseMock() {
  const headers = new Map();
  return {
    getHeader(name) { return headers.get(name); },
    setHeader(name, value) { headers.set(name, value); },
    cookies() { return headers.get("set-cookie") ?? []; }
  };
}

test("large encrypted SSO sessions survive chunked HttpOnly cookies", async () => {
  const names = ["SSO_ENABLED", "SSO_REQUIRED", "SSO_PROVIDERS", "SSO_SESSION_SECRET", "SSO_SECURE_COOKIE"];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  Object.assign(process.env, {
    SSO_ENABLED: "true",
    SSO_REQUIRED: "true",
    SSO_PROVIDERS: "openshift",
    SSO_SESSION_SECRET: "test-session-secret",
    SSO_SECURE_COOKIE: "false"
  });
  try {
    const auth = new AuthManager();
    const now = Math.floor(Date.now() / 1000);
    const sealed = auth.seal({ user: "alice", groups: ["sre"], provider: "openshift", token: "x".repeat(9000), issuedAt: now, lastSeen: now, validatedAt: now, expiresAt: now + 3600 }, "session");
    const response = responseMock();
    auth.setCookie(response, auth.cookieName, sealed, { maxAge: 3600 });
    const setCookies = response.cookies();
    assert.ok(setCookies.length > 3);
    const cookieHeader = setCookies.filter((cookie) => !cookie.includes("Max-Age=0")).map((cookie) => cookie.split(";", 1)[0]).join("; ");
    const principal = await auth.resolve({ headers: { cookie: cookieHeader } }, responseMock());
    assert.deepEqual(principal, { user: "alice", groups: ["sre"], provider: "openshift" });
  } finally {
    for (const name of names) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  }
});
