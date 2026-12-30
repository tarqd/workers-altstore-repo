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

async function fingerprint(secret) {
  const bytes = new TextEncoder().encode(secret);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toHex();
}

function consent(callback, failed = false) {
  // Only exact allowlisted HTTPS callback strings reach this page.
  const body = `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect Feather Publisher</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f2f5f9;color:#151e32;font:16px/1.5 system-ui,sans-serif}
main{max-width:465px;background:white;margin:8vh auto;padding:32px;border:1px solid #dce2ef;border-radius:20px}
h1{line-height:1.18;font-size:26px;letter-spacing:-.6px}small{color:#4f5f76;overflow-wrap:anywhere}
label{display:block;font-weight:600;margin:24px auto 8px}input,button{font:inherit;border-radius:9px;padding:11px 14px}
input{width:100%;border:1px solid #9daabe}button{border:0;font-weight:600;cursor:pointer;background:#eaeef6;color:#253250}
button:first-child{background:#4235bb;color:white}footer{display:flex;gap:10px;margin:24px 0 16px}
strong{color:#4334ae}[role=alert]{color:#ac223e}
</style>
<main><strong>Feather Publisher</strong><h1>Allow ChatGPT to manage your repository?</h1>
<p>This connection can read the private source link, edit apps, publish releases and permanently delete files.</p>
<small>Return address<br>${callback}</small>
<form method="post">
<label for="password">Owner password</label>
<input type="password" id="password" name="password" autocomplete="current-password" required>
${failed ? '<p role="alert">Incorrect password. Try again.</p>' : ""}
<footer><button name="decision" value="allow">Allow access</button>
<button name="decision" value="deny" formnovalidate>Cancel</button></footer>
</form><small>Only approve a connection you started in ChatGPT.</small></main></html>`;
  return new Response(body, {
    status: failed ? 403 : 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://chatgpt.com",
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
  if (url.pathname !== "/authorize" || !env.OWNER_PASSWORD)
    return new Response(null, { status: 404 });
  const clientId = url.searchParams.get("client_id") || "";
  if (
    clientId.includes(":") &&
    !/^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]+\/)?client\.json$/.test(
      clientId,
    )
  )
    return new Response("Unexpected client", { status: 400 });
  const api = env.OAUTH_PROVIDER;
  const auth = await api.parseAuthRequest(req).catch(() => null);
  if (
    !auth ||
    !chatCallback(auth.redirectUri) ||
    !auth.state ||
    auth.codeChallengeMethod !== "S256" ||
    !/^[\w-]{43}$/.test(auth.codeChallenge || "") ||
    auth.scope.some((s) => ![scope, "offline_access"].includes(s)) ||
    (auth.scope.length && !auth.scope.includes(scope))
  )
    return new Response("Invalid authorization request", { status: 400 });
  if (req.method === "GET") return consent(auth.redirectUri);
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
  const owner = await fingerprint(env.OWNER_PASSWORD);
  if ((await fingerprint(form.get("password") || "")) !== owner)
    return consent(auth.redirectUri, true);
  const { redirectTo } = await api.completeAuthorization({
    request: auth,
    userId: "owner",
    metadata: { client: "ChatGPT" },
    scope: auth.scope.length ? auth.scope : [scope],
    props: { owner },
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
          !env.OWNER_PASSWORD ||
          ctx.props?.owner !== (await fingerprint(env.OWNER_PASSWORD)) ||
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
      if (!Array.isArray(uris) || !uris.length || !uris.every(chatCallback))
        return {
          code: "invalid_redirect_uri",
          description: "Use the ChatGPT callback URL.",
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
