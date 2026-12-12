import fs from 'fs';
import path from 'path';
import { joinBasePath } from './basePath.js';
import type { ResourceTarget } from './oauthConsentResource.js';
import { logger } from './logger.js';

/**
 * Shared holder for the frontend dist directory.
 *
 * `AppServer.findAndServeFrontend()` discovers the built SPA at startup and
 * registers it here so server-rendered endpoints (e.g. the OAuth consent
 * screen) can boot the SPA shell with extra context injected. Kept out of
 * `server.ts` to avoid the controller depending on the server class.
 */
let frontendDistPath: string | null = null;

export const setFrontendDistPath = (value: string | null): void => {
  frontendDistPath = value;
};

export const getFrontendDistPath = (): string | null => frontendDistPath;

/**
 * RFC 7591 client metadata surfaced on the consent screen as trust signals.
 */
export type ConsentClientInfo = {
  clientUri?: string;
  policyUri?: string;
  tosUri?: string;
  logoUri?: string;
  contacts?: string[];
  applicationType?: string;
};

/**
 * Data the OAuth consent screen needs to render. This is the security-relevant
 * payload the server hands to the React SPA: the server has already validated
 * the request and resolved the authenticated user before this is built, and the
 * SPA only renders what it is given.
 */
export type OAuthConsentContext = {
  clientName: string;
  scopes: { name: string; description: string }[];
  // Fields echoed back on the POST to /oauth/authorize so the decision is bound
  // to the exact request that was authorized.
  clientId: string;
  redirectUri: string;
  responseType: string;
  scope: string;
  state?: string;
  codeChallenge?: string;
  codeChallengeMethod?: string;
  token?: string;
  // RFC 8707 `resource` — which MCPHub target the client wants to access.
  resource?: ResourceTarget;
  // RFC 7591 client identity / trust metadata (populated when registered).
  client?: ConsentClientInfo;
};

/**
 * Escape a value for use inside a double-quoted HTML attribute.
 */
function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Nested pages such as /market/:serverName and /oauth/authorize need the
// dashboard base before any relative ./assets/... script or stylesheet.
export function readFrontendShell(basePath: string): string | null {
  if (!frontendDistPath) {
    return null;
  }

  const indexPath = path.join(frontendDistPath, 'index.html');
  if (!fs.existsSync(indexPath)) {
    return null;
  }

  let html: string;
  try {
    html = fs.readFileSync(indexPath, 'utf8');
  } catch (error) {
    logger.warn('Failed to read frontend index.html:', error);
    return null;
  }

  const baseHref = joinBasePath(basePath, '/');
  const baseTag = `<base href="${escapeHtmlAttribute(baseHref)}">`;
  return html.replace(/<head\b[^>]*>/i, (head) => head + baseTag);
}

/** Boot the consent screen with the validated request context. */
export function injectOAuthConsentShell(context: OAuthConsentContext): string | null {
  let html = readFrontendShell(process.env.BASE_PATH || '');
  if (!html) return null;

  // Neutralize `</script>` / `<!--` so the serialized context cannot break out
  // of the inline script element.
  const safeJson = JSON.stringify(context).replace(/</g, '\\u003c');
  const contextScript = `<script>window.__OAUTH_CONSENT_CONTEXT__ = ${safeJson};</script>`;

  // Inject the context script at the end of <head>, before the deferred module
  // entry executes, so the SPA always sees it after boot.
  const headCloseRe = /<\/head>/i;
  const headCloseMatch = html.match(headCloseRe);
  if (headCloseMatch) {
    html = html.replace(headCloseRe, `${contextScript}</head>`);
  } else {
    // Defensive: no closing head tag, append before </body>.
    html = html.replace(/<\/body>/i, `${contextScript}</body>`);
  }

  return html;
}
