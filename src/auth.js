import { promises as fs } from "node:fs";
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from "node:crypto";

const serviceAccountTokenFile = "/var/run/secrets/kubernetes.io/serviceaccount/token";
const serviceAccountNamespaceFile = "/var/run/secrets/kubernetes.io/serviceaccount/namespace";
const serviceAccountCaFile = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt";
const cookieLimit = 3800;
const cookieChunkSize = 2500;
const maxCookieChunks = 16;

const truthy = (value) => ["1", "true", "yes", "on"].includes(String(value ?? "").toLowerCase());
const durationSeconds = (value, fallback) => {
  const match = String(value ?? "").trim().match(/^(\d+)\s*(s|m|h|d)?$/i);
  if (!match) return fallback;
  const amount = Number(match[1]);
  return amount * ({ s: 1, m: 60, h: 3600, d: 86400 }[String(match[2] ?? "s").toLowerCase()] ?? 1);
};
const base64url = (value) => Buffer.from(value).toString("base64url");
const fromBase64url = (value) => Buffer.from(value, "base64url");
const sha256 = (value) => createHash("sha256").update(value).digest();
const formEncode = (values) => new URLSearchParams(Object.entries(values).filter(([, value]) => value !== undefined && value !== "")).toString();

function parseCookieHeader(header = "") {
  return Object.fromEntries(header.split(";").map((part) => {
    const index = part.indexOf("=");
    return index < 0 ? ["", ""] : [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function appendSetCookie(response, cookie) {
  const current = response.getHeader("set-cookie");
  response.setHeader("set-cookie", current ? [...(Array.isArray(current) ? current : [current]), cookie] : [cookie]);
}

function cookieValue(cookies, name) {
  if (cookies[name]) return cookies[name];
  const chunks = [];
  for (let index = 0; index < maxCookieChunks; index += 1) {
    const chunk = cookies[`${name}.${index}`];
    if (chunk === undefined) break;
    chunks.push(chunk);
  }
  return chunks.length ? chunks.join("") : "";
}

function encodeCookieValue(name, value, attributes) {
  return `${name}=${encodeURIComponent(value)}; ${attributes.join("; ")}`;
}

function safeReturnPath(value, fallback) {
  try {
    const path = new URL(String(value ?? fallback), "https://pipeline-atlas.invalid").pathname + (new URL(String(value ?? fallback), "https://pipeline-atlas.invalid").search || "");
    return path.startsWith("/") && !path.startsWith("//") ? path : fallback;
  } catch {
    return fallback;
  }
}

function claimValue(value) {
  if (Array.isArray(value)) return value.map(String).slice(0, 64);
  if (typeof value === "string") return value.split(/[\s,]+/).filter(Boolean).slice(0, 64);
  return [];
}

function equalText(left, right) {
  const a = Buffer.from(String(left ?? ""));
  const b = Buffer.from(String(right ?? ""));
  return a.length === b.length && timingSafeEqual(a, b);
}

function jsonResponse(response, status, payload) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.end(JSON.stringify(payload));
}

function redirect(response, location) {
  response.writeHead(302, { location, "cache-control": "no-store" });
  response.end();
}

export class AuthManager {
  constructor({ routeBasePath = "", log = () => {} } = {}) {
    this.routeBasePath = routeBasePath;
    this.log = log;
    this.enabled = truthy(process.env.SSO_ENABLED) || String(process.env.SSO_MODE ?? "").toLowerCase() !== "off" && truthy(process.env.SSO_REQUIRED);
    this.required = truthy(process.env.SSO_REQUIRED) || String(process.env.SSO_MODE ?? "").toLowerCase() === "required";
    const requestedProviders = String(process.env.SSO_PROVIDERS ?? process.env.SSO_PROVIDER ?? "openshift,oidc").trim().toLowerCase();
    this.providers = [...new Set((requestedProviders === "both" ? ["openshift", "oidc"] : requestedProviders.split(",")).map((provider) => provider.trim()).filter((provider) => ["openshift", "oidc"].includes(provider)))];
    this.provider = this.providers[0] ?? "openshift";
    this.publicOrigin = String(process.env.SSO_PUBLIC_ORIGIN ?? "").trim().replace(/\/$/, "");
    this.secureCookie = process.env.SSO_SECURE_COOKIE === undefined ? String(process.env.NODE_ENV ?? "").toLowerCase() === "production" : truthy(process.env.SSO_SECURE_COOKIE);
    this.secret = String(process.env.SSO_SESSION_SECRET ?? process.env.SESSION_SECRET ?? "");
    this.maxAge = durationSeconds(process.env.SSO_SESSION_MAX_AGE, 8 * 3600);
    this.idleTimeout = durationSeconds(process.env.SSO_SESSION_IDLE_TIMEOUT, 15 * 60);
    this.revalidateInterval = durationSeconds(process.env.SSO_OPENSHIFT_REVALIDATE_INTERVAL, 5 * 60);
    this.maxStale = durationSeconds(process.env.SSO_OPENSHIFT_MAX_STALE, 60 * 60);
    this.cookieName = this.secureCookie ? "__Host-pipeline_atlas_session" : "pipeline_atlas_session";
    this.stateCookieName = this.secureCookie ? "__Host-pipeline_atlas_oauth" : "pipeline_atlas_oauth";
    this.discoveryCache = new Map();
  }

  describe() {
    return {
      enabled: this.enabled,
      required: this.required,
      provider: this.provider,
      providers: this.providers,
      secureCookie: this.secureCookie,
      maxAgeSeconds: this.maxAge,
      idleTimeoutSeconds: this.idleTimeout,
      loginPath: this.route("/oauth/start"),
      logoutPath: this.route("/api/auth/logout")
    };
  }

  route(pathname) {
    return `${this.routeBasePath}${pathname}`;
  }

  configured(provider = this.provider) {
    return this.enabled && Boolean(this.secret) && this.providers.includes(provider);
  }

  cookieKey(purpose) {
    return sha256(Buffer.concat([Buffer.from(this.secret), Buffer.from(":pipeline-atlas:"), Buffer.from(purpose)]));
  }

  seal(payload, purpose) {
    if (!this.secret) throw new Error("SSO_SESSION_SECRET is required when SSO is enabled");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.cookieKey(purpose), iv);
    const plaintext = Buffer.from(JSON.stringify(payload));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return [iv, cipher.getAuthTag(), ciphertext].map(base64url).join(".");
  }

  open(value, purpose) {
    const [ivValue, tagValue, ciphertextValue] = String(value ?? "").split(".");
    if (!ivValue || !tagValue || !ciphertextValue) return null;
    try {
      const decipher = createDecipheriv("aes-256-gcm", this.cookieKey(purpose), fromBase64url(ivValue));
      decipher.setAuthTag(fromBase64url(tagValue));
      return JSON.parse(Buffer.concat([decipher.update(fromBase64url(ciphertextValue)), decipher.final()]).toString("utf8"));
    } catch {
      return null;
    }
  }

  setCookie(response, name, value, { maxAge, sameSite = "Strict" } = {}) {
    const attributes = ["Path=/", "HttpOnly", `SameSite=${sameSite}`];
    if (this.secureCookie) attributes.push("Secure");
    if (maxAge !== undefined) attributes.push(`Max-Age=${Math.max(0, Math.floor(maxAge))}`);
    const text = String(value ?? "");
    const chunks = text ? text.match(new RegExp(`.{1,${cookieChunkSize}}`, "g")) ?? [""] : [""];
    const activeNames = chunks.map((_, index) => `${name}.${index}`);
    const staleNames = [name, ...Array.from({ length: maxCookieChunks }, (_, index) => `${name}.${index}`)];
    const deleteAttributes = [...attributes.filter((attribute) => !attribute.startsWith("Max-Age=")), "Max-Age=0"];
    for (const staleName of staleNames) {
      if (!activeNames.includes(staleName)) appendSetCookie(response, encodeCookieValue(staleName, "", deleteAttributes));
    }
    chunks.forEach((chunk, index) => appendSetCookie(response, encodeCookieValue(activeNames[index], chunk, attributes)));
  }

  clearCookie(response, name) {
    this.setCookie(response, name, "", { maxAge: 0 });
  }

  requestOrigin(request) {
    if (this.publicOrigin) return this.publicOrigin;
    const protocol = String(request.headers["x-forwarded-proto"] ?? "http").split(",")[0].trim();
    const host = String(request.headers["x-forwarded-host"] ?? request.headers.host ?? "localhost").split(",")[0].trim();
    return `${protocol}://${host}`;
  }

  async readFile(pathname) {
    try { return (await fs.readFile(pathname, "utf8")).trim(); } catch { return ""; }
  }

  async serviceAccountToken() {
    return String(process.env.SSO_OPENSHIFT_TOKEN ?? await this.readFile(process.env.SSO_OPENSHIFT_TOKEN_FILE ?? serviceAccountTokenFile)).trim();
  }

  async openshiftClientId() {
    const namespace = String(process.env.POD_NAMESPACE ?? await this.readFile(process.env.SSO_OPENSHIFT_NAMESPACE_FILE ?? serviceAccountNamespaceFile)).trim();
    const serviceAccount = String(process.env.SSO_OPENSHIFT_SERVICE_ACCOUNT ?? process.env.SERVICE_ACCOUNT_NAME ?? "pipeline-atlas").trim();
    return String(process.env.SSO_OPENSHIFT_CLIENT_ID ?? (namespace ? `system:serviceaccount:${namespace}:${serviceAccount}` : ""));
  }

  async requestJson(endpoint, options = {}) {
    const response = await fetch(endpoint, { ...options, signal: AbortSignal.timeout(10_000) });
    const text = await response.text();
    let payload = {};
    try { payload = text ? JSON.parse(text) : {}; } catch { throw new Error(`SSO endpoint returned non-JSON response (${response.status})`); }
    if (!response.ok) {
      const error = new Error(payload.error_description ?? payload.message ?? `SSO endpoint returned ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  async discovery(provider = this.provider) {
    const cached = this.discoveryCache.get(provider);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    let issuer;
    let endpoint;
    if (provider === "openshift") {
      endpoint = String(process.env.SSO_OPENSHIFT_API_URL ?? "https://openshift.default.svc").replace(/\/$/, "") + "/.well-known/oauth-authorization-server";
    } else {
      issuer = String(process.env.SSO_OIDC_ISSUER ?? "").replace(/\/$/, "");
      if (!issuer) throw new Error("SSO_OIDC_ISSUER is required for OIDC");
      endpoint = `${issuer}/.well-known/openid-configuration`;
    }
    const value = await this.requestJson(endpoint);
    if (!value.authorization_endpoint || !value.token_endpoint) throw new Error("SSO discovery did not return authorization and token endpoints");
    this.discoveryCache.set(provider, { value, expiresAt: Date.now() + 5 * 60_000 });
    return value;
  }

  async providerStatus(provider = this.provider) {
    if (!this.enabled || !this.providers.includes(provider)) return { state: "disabled", provider };
    if (!this.secret) return { state: "misconfigured", reason: "SSO_SESSION_SECRET is not configured" };
    if (provider === "openshift" && String(process.env.SSO_OPENSHIFT_ENABLED ?? "auto").toLowerCase() === "false") return { state: "disabled" };
    try {
      await this.discovery(provider);
      return { state: "available", provider };
    } catch (error) {
      return { state: "unavailable", provider, reason: error.message };
    }
  }

  async start(request, response, url) {
    const provider = String(url.searchParams.get("provider") ?? this.provider).toLowerCase();
    if (!this.enabled || !this.providers.includes(provider)) return jsonResponse(response, 404, { error: "SSO provider is not enabled" });
    if (!this.configured(provider)) return jsonResponse(response, 503, { error: "SSO is enabled but its session secret or provider configuration is missing" });
    try {
      const discovery = await this.discovery(provider);
      const state = randomBytes(32).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const returnPath = safeReturnPath(url.searchParams.get("return"), this.routeBasePath || "/");
      const redirectUri = `${this.requestOrigin(request)}${this.route("/oauth/callback")}`;
      const clientId = provider === "openshift" ? await this.openshiftClientId() : String(process.env.SSO_OIDC_CLIENT_ID ?? "");
      if (!clientId) throw new Error("SSO client ID is not configured");
      const scope = provider === "openshift" ? String(process.env.SSO_OPENSHIFT_SCOPES ?? "user:info") : String(process.env.SSO_OIDC_SCOPES ?? "openid profile email groups");
      const oauthState = { state, verifier, provider, returnPath, redirectUri, expiresAt: Math.floor(Date.now() / 1000) + 600 };
      const sealed = this.seal(oauthState, "oauth");
      if (sealed.length > cookieLimit) throw new Error("SSO state is too large");
      this.setCookie(response, this.stateCookieName, sealed, { maxAge: 600, sameSite: "Lax" });
      const query = formEncode({ client_id: clientId, response_type: "code", redirect_uri: redirectUri, scope, state, code_challenge: challenge, code_challenge_method: "S256" });
      return redirect(response, `${discovery.authorization_endpoint}${discovery.authorization_endpoint.includes("?") ? "&" : "?"}${query}`);
    } catch (error) {
      this.log("warn", "sso_login_start_failed", { provider, message: error.message });
      return redirect(response, `${this.route("/login")}?error=${encodeURIComponent("SSO is temporarily unavailable")}`);
    }
  }

  async exchange(provider, discovery, code, state) {
    const clientId = provider === "openshift" ? await this.openshiftClientId() : String(process.env.SSO_OIDC_CLIENT_ID ?? "");
    const secret = provider === "openshift" ? await this.serviceAccountToken() : String(process.env.SSO_OIDC_CLIENT_SECRET ?? "");
    const body = formEncode({ grant_type: "authorization_code", code, redirect_uri: state.redirectUri, client_id: clientId, client_secret: secret, code_verifier: state.verifier });
    const headers = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
    if (provider === "openshift" && clientId && secret) headers.authorization = `Basic ${Buffer.from(`${clientId}:${secret}`).toString("base64")}`;
    const token = await this.requestJson(discovery.token_endpoint, { method: "POST", headers, body });
    if (!token.access_token) throw new Error("SSO token response did not contain an access token");
    return token;
  }

  async identity(provider, discovery, token) {
    const userinfoEndpoint = provider === "openshift"
      ? String(process.env.SSO_OPENSHIFT_USERINFO_URL ?? "https://kubernetes.default.svc/apis/user.openshift.io/v1/users/~")
      : discovery.userinfo_endpoint;
    if (!userinfoEndpoint) throw new Error("OIDC discovery did not return a userinfo endpoint");
    const info = await this.requestJson(userinfoEndpoint, { headers: { authorization: `Bearer ${token.access_token}`, accept: "application/json" } });
    const user = provider === "openshift"
      ? String(info.metadata?.name ?? info.username ?? info.name ?? "")
      : String(info[process.env.SSO_OIDC_USERNAME_CLAIM ?? "preferred_username"] ?? info.preferred_username ?? info.email ?? info.sub ?? "");
    const groups = provider === "openshift"
      ? claimValue(info.groups)
      : claimValue(info[process.env.SSO_OIDC_GROUPS_CLAIM ?? "groups"]);
    if (!user) throw new Error("SSO userinfo did not contain a user identity");
    return { user, groups };
  }

  async callback(request, response, url) {
    const cookies = parseCookieHeader(request.headers.cookie);
    const state = this.open(cookieValue(cookies, this.stateCookieName), "oauth");
    this.clearCookie(response, this.stateCookieName);
    if (!state || state.expiresAt <= Math.floor(Date.now() / 1000) || !url.searchParams.get("state") || !equalText(state.state, url.searchParams.get("state"))) {
      return redirect(response, `${this.route("/login")}?error=${encodeURIComponent("The SSO sign-in expired or was invalid")}`);
    }
    if (url.searchParams.get("error") || !url.searchParams.get("code")) return redirect(response, `${this.route("/login")}?error=${encodeURIComponent("The identity provider did not complete sign-in")}`);
    try {
      const discovery = await this.discovery(state.provider);
      const token = await this.exchange(state.provider, discovery, url.searchParams.get("code"), state);
      const identity = await this.identity(state.provider, discovery, token);
      const now = Math.floor(Date.now() / 1000);
      const expiresAt = now + Math.min(this.maxAge, Number(token.expires_in ?? this.maxAge));
      const session = { user: identity.user, groups: identity.groups, provider: state.provider, token: state.provider === "openshift" ? token.access_token : "", issuedAt: now, lastSeen: now, validatedAt: now, expiresAt };
      const sealed = this.seal(session, "session");
       if (sealed.length > cookieChunkSize * maxCookieChunks) throw new Error("SSO session claims exceed the supported cookie budget");
      this.setCookie(response, this.cookieName, sealed, { maxAge: expiresAt - now });
      return redirect(response, safeReturnPath(state.returnPath, this.routeBasePath || "/"));
    } catch (error) {
      this.log("warn", "sso_callback_failed", { provider: state.provider, message: error.message });
      return redirect(response, `${this.route("/login")}?error=${encodeURIComponent("SSO sign-in failed")}`);
    }
  }

  async resolve(request, response) {
    if (!this.enabled) return null;
    const value = cookieValue(parseCookieHeader(request.headers.cookie), this.cookieName);
    const session = this.open(value, "session");
    const now = Math.floor(Date.now() / 1000);
    if (!session || session.expiresAt <= now || session.lastSeen + this.idleTimeout <= now) {
      if (value) this.clearCookie(response, this.cookieName);
      return null;
    }
    if (session.provider === "openshift" && session.token && session.validatedAt + this.revalidateInterval <= now) {
      try {
        const identity = await this.identity("openshift", await this.discovery("openshift"), { access_token: session.token });
        if (identity.user !== session.user) throw new Error("OpenShift identity changed");
        session.groups = identity.groups;
        session.validatedAt = now;
      } catch (error) {
        if (session.validatedAt + this.maxStale <= now) {
          this.clearCookie(response, this.cookieName);
          return null;
        }
        this.log("warn", "sso_revalidation_deferred", { provider: "openshift", message: error.message });
      }
    }
    if (now - session.lastSeen >= 300 || session.validatedAt !== now) {
      session.lastSeen = now;
      const sealed = this.seal(session, "session");
      this.setCookie(response, this.cookieName, sealed, { maxAge: session.expiresAt - now });
    }
    return { user: session.user, groups: session.groups ?? [], provider: session.provider };
  }

  async handle(request, response, url) {
    if (request.method === "GET" && url.pathname === "/oauth/start") return this.start(request, response, url);
    if (request.method === "GET" && url.pathname === "/oauth/callback") return this.callback(request, response, url);
    if (request.method === "GET" && url.pathname === "/login") return this.loginPage(response, url.searchParams.get("error"));
    if (request.method === "GET" && url.pathname === "/api/auth/session") {
      const principal = await this.resolve(request, response);
      return jsonResponse(response, 200, { authenticated: Boolean(principal), required: this.required, provider: this.provider, providers: this.providers, principal: principal ? { user: principal.user, groups: principal.groups, provider: principal.provider } : null, loginUrl: this.route("/oauth/start"), loginUrls: Object.fromEntries(this.providers.map((provider) => [provider, `${this.route("/oauth/start")}?provider=${provider}`])) });
    }
    if (request.method === "POST" && url.pathname === "/api/auth/logout") {
      this.clearCookie(response, this.cookieName);
      return jsonResponse(response, 200, { ok: true, logoutUrl: String(process.env.SSO_LOGOUT_URL ?? "") || null });
    }
    return false;
  }

  async loginPage(response, error = "") {
    if (!this.enabled) return redirect(response, this.route("/"));
    const labels = { openshift: "OpenShift", oidc: String(process.env.SSO_OIDC_DISPLAY_NAME ?? "Corporate SSO") };
    const providerLabel = this.providers.map((provider, index) => `${index ? `</a><a class="button" href="${this.route("/oauth/start")}?provider=${provider}&return=${encodeURIComponent(this.routeBasePath || "/")}">Continue with ` : ""}${labels[provider] ?? provider}`).join("");
    const status = error ? `<p class="error">${String(error).replace(/[<>&"]/g, "")}</p>` : "";
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in · Pipeline Atlas</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f5f6fb;color:#18223c;font:16px system-ui,sans-serif}.card{width:min(420px,calc(100% - 36px));padding:32px;border:1px solid #dae0eb;border-radius:18px;background:#fff;box-shadow:0 20px 60px #17223b18}.mark{width:42px;height:42px;border-radius:12px;background:#4338ca;color:#fff;display:grid;place-items:center;font-weight:800;font-size:22px}.eyebrow{margin:23px 0 5px;color:#505d75;font-size:12px;letter-spacing:.1em}.error{padding:10px 12px;border-radius:8px;background:#ffebef;color:#a1273d;font-size:14px}.button{display:block;padding:12px 16px;border-radius:8px;text-align:center;background:#4338ca;color:#fff;text-decoration:none;font-weight:700}.small{margin-top:18px;color:#505d75;font-size:13px;line-height:1.5}</style></head><body><main class="card"><div class="mark">P</div><p class="eyebrow">PIPELINE ATLAS</p><h1>Sign in to delivery intelligence</h1>${status}<a class="button" href="${this.route("/oauth/start")}?return=${encodeURIComponent(this.routeBasePath || "/")}">Continue with ${providerLabel}</a><p class="small">Your identity and group membership control access to delivery data. The session is stored in an encrypted, HttpOnly browser cookie.</p></main></body></html>`;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.end(html);
  }

  isPublicPath(pathname) {
    return pathname === "/api/health" || pathname === "/health" || pathname === "/api/config" || pathname === "/metrics/prometheus" ||
      pathname === "/api/auth/session" || pathname === "/login" || pathname === "/oauth/start" || pathname === "/oauth/callback" ||
      pathname === "/favicon.svg" || pathname === "/modern.css" || pathname === "/app.js";
  }

  requireLogin(request, response, pathname = request.url ?? "") {
    if (pathname.startsWith("/api/") || pathname.startsWith("/metrics/")) return jsonResponse(response, 401, { error: "Authentication required", loginUrl: this.route("/oauth/start") });
    return redirect(response, `${this.route("/login")}?return=${encodeURIComponent(this.route("/"))}`);
  }
}
