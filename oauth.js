import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  OAuthProvider,
  authorizationErrorRedirect,
} from "@cloudflare/workers-oauth-provider";

const scope = "repo:manage";
const chatCallback = (uri) =>
  typeof uri === "string" &&
  /^https:\/\/chatgpt\.com\/(connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]+)$/.test(
    uri,
  );

const claudeCallback = "https://claude.ai/api/mcp/auth_callback";
const codeClient = "https://claude.ai/oauth/claude-code-client-metadata";

// Classify only fixed callbacks before looking up a metadata document.
// The provider then verifies the request against the registered redirect URIs.
function clientFor(clientId, redirect) {
  const dynamic = clientId && !clientId.includes(":");
  if (
    chatCallback(redirect) &&
    (dynamic ||
      /^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]+\/)?client\.json$/.test(
        clientId,
      ))
  )
    return "ChatGPT";
  if (
    redirect === claudeCallback &&
    (dynamic ||
      (clientId !== codeClient &&
        /^https:\/\/claude\.ai\/[\w./~-]+$/.test(clientId)))
  )
    return "Claude";
  if (
    clientId === codeClient &&
    /^http:\/\/(?:localhost|127\.0\.0\.1):[1-9]\d{0,4}\/callback$/.test(
      redirect,
    ) &&
    URL.canParse(redirect)
  )
    return "Claude Code";
  return null;
}

// Only trust Access assertions signed by this team for this single application.
let keySet;
async function isOwner(req, env) {
  const jwt = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!jwt || !env.ACCESS_AUD || !env.ACCESS_ISSUER || !env.OWNER_EMAIL)
    return false;
  keySet ??= createRemoteJWKSet(
    new URL("/cdn-cgi/access/certs", env.ACCESS_ISSUER),
  );
  try {
    const { payload } = await jwtVerify(jwt, keySet, {
      algorithms: ["RS256"],
      issuer: env.ACCESS_ISSUER,
      audience: env.ACCESS_AUD,
      requiredClaims: ["exp", "sub", "email"],
    });
    return payload.type === "app" && payload.email === env.OWNER_EMAIL;
  } catch {
    return false;
  }
}

function consent(callback, client) {
  // Only validated callback strings and fixed client labels reach this page.
  const body = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect Feather Publisher</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f2f5f9;color:#151e32;font:16px/1.5 system-ui,sans-serif}
main{max-width:465px;background:white;margin:8vh auto;padding:32px;border:1px solid #dce2ef;border-radius:20px}
h1{line-height:1.18;font-size:26px;letter-spacing:-.6px}small{color:#4f5f76;overflow-wrap:anywhere}
button{font:inherit;border-radius:9px;padding:11px 14px}
button{border:0;font-weight:600;cursor:pointer;background:#eaeef6;color:#253250}
button:first-child{background:#4235bb;color:white}footer{display:flex;gap:10px;margin:24px 0 16px}
strong{color:#4334ae}
</style>
<main><strong>Feather Publisher</strong><h1>Allow ${client} to manage your repository?</h1>
<p>This connection can read the private source link, edit apps, publish releases and permanently delete files.</p>
<small>Return address<br>${callback}</small>
<form method="post">
<p>Signed in with Cloudflare Access</p>
<footer><button name="decision" value="allow">Allow access</button>
<button name="decision" value="deny" formnovalidate>Cancel</button></footer>
</form><small>Only approve a connection you started in ${client}.</small></main></html>`;
  return new Response(body, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' " +
        new URL(callback).origin,
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      // Same-origin form POSTs need an Origin header, including on Safari.
      "Referrer-Policy": "same-origin",
      "Cache-Control": "no-store",
    },
  });
}

async function authorize(req, env) {
  const url = new URL(req.url);
  if (url.pathname !== "/authorize") return new Response(null, { status: 404 });
  if (!(await isOwner(req, env)))
    return new Response("Cloudflare Access sign-in required", { status: 403 });
  const clientId = url.searchParams.get("client_id") || "";
  const redirect = url.searchParams.get("redirect_uri");
  const client = clientFor(clientId, redirect);
  if (!client)
    return new Response("Unsupported OAuth client or callback.", {
      status: 400,
    });
  const api = env.OAUTH_PROVIDER;
  const auth = await api.parseAuthRequest(req).catch(() => null);
  if (
    !auth ||
    auth.clientId !== clientId ||
    auth.redirectUri !== redirect ||
    !auth.state ||
    auth.codeChallengeMethod !== "S256" ||
    !/^[\w-]{43}$/.test(auth.codeChallenge || "") ||
    auth.scope.some((s) => ![scope, "offline_access"].includes(s)) ||
    (auth.scope.length && !auth.scope.includes(scope))
  )
    return new Response("Invalid authorization request", { status: 400 });
  if (req.method === "GET") return consent(auth.redirectUri, client);
  if (
    req.method !== "POST" ||
    req.headers.get("Origin") !== env.ORIGIN ||
    !req.headers
      .get("Content-Type")
      ?.startsWith("application/x-www-form-urlencoded") ||
    Number(req.headers.get("Content-Length")) > 4096
  )
    return new Response(null, { status: 403 });
  const form = await req.formData();
  if (form.get("decision") !== "allow")
    return Response.redirect(
      authorizationErrorRedirect(auth, "access_denied"),
      303,
    );
  const { redirectTo } = await api.completeAuthorization({
    request: auth,
    userId: "owner",
    metadata: { client },
    scope: auth.scope.length ? auth.scope : [scope],
    props: { owner: env.OWNER_EMAIL, audience: env.ACCESS_AUD },
    revokeExistingGrants: true,
  });
  return Response.redirect(redirectTo, 303);
}

export function oauth(origin, mcp) {
  return new OAuthProvider({
    apiRoute: "/mcp",
    apiHandler: {
      async fetch(req, env, ctx) {
        if (
          !env.OWNER_EMAIL ||
          !env.ACCESS_AUD ||
          ctx.props?.owner !== env.OWNER_EMAIL ||
          ctx.props?.audience !== env.ACCESS_AUD ||
          !ctx.auth?.scope.includes(scope)
        )
          return new Response(null, {
            status: 401,
            headers: {
              "WWW-Authenticate":
                'Bearer error="invalid_token", resource_metadata="' +
                origin +
                '/.well-known/oauth-protected-resource/mcp"',
            },
          });
        return mcp(env, req);
      },
    },
    defaultHandler: { fetch: authorize },
    authorizeEndpoint: "/authorize",
    tokenEndpoint: "/oauth/token",
    clientRegistrationEndpoint: "/oauth/register",
    clientRegistrationCallback({ clientMetadata }) {
      const uris = clientMetadata.redirect_uris;
      if (
        !Array.isArray(uris) ||
        !uris.length ||
        !(
          uris.every(chatCallback) ||
          uris.every((uri) => uri === claudeCallback)
        )
      )
        return {
          code: "invalid_redirect_uri",
          description: "Use the ChatGPT or Claude callback URL.",
        };
    },
    clientIdMetadataDocumentEnabled: true,
    resourceMetadata: {
      resource: origin + "/mcp",
      authorization_servers: [origin],
    },
    scopesSupported: [scope, "offline_access"],
    requiredScopes: [scope],
    accessTokenTTL: 3600,
    refreshTokenTTL: 30 * 86400,
  });
}
