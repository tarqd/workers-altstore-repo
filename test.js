import { generateKeyPair, exportJWK, SignJWT } from "jose";
const pair = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(pair.publicKey)), kid: "key1", alg: "RS256" };
async function assertion(overrides = {}) {
  return new SignJWT({
    email: bindings.OWNER_EMAIL,
    sub: "owner",
    type: "app",
    iss: bindings.ACCESS_ISSUER,
    aud: [bindings.ACCESS_AUD],
    exp: Math.floor(Date.now() / 1000) + 120,
    ...overrides,
  })
    .setProtectedHeader({ alg: "RS256", kid: "key1" })
    .sign(pair.privateKey);
}
import { test } from "node:test";
import assert from "node:assert/strict";
import { Miniflare } from "miniflare";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const origin = "http://127.0.0.1:18962";
const bindings = {
  ORIGIN: origin,
  ADMIN_TOKEN: "token",
  ACCESS_ISSUER: "https://test.cloudflareaccess.com",
  ACCESS_AUD: "app-id",
  OWNER_EMAIL: "owner@example.org",
  READ_KEY: "read",
  UPLOAD_KEY: "upload",
};
const bundleIdentifier = "org.test.app";
const app = { bundleIdentifier };
const data = Buffer.from("PK\x03\x04test");
const hostedCallback = "https://claude.ai/api/mcp/auth_callback";
const hostedClient = "https://claude.ai/oauth/test-client.json";
const codeClient = "https://claude.ai/oauth/claude-code-client-metadata";
async function setup(t, extra = {}) {
  const mf = new Miniflare({
    port: 18962,
    host: "127.0.0.1",
    cf: false,
    outboundService: async (req) => {
      if ([hostedClient, codeClient].includes(req.url)) {
        const native = req.url === codeClient;
        return Response.json({
          client_id: req.url,
          client_name: native ? "Claude Code" : "Claude",
          redirect_uris: native
            ? ["http://localhost/callback", "http://127.0.0.1/callback"]
            : [hostedCallback],
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          token_endpoint_auth_method: "none",
        });
      }
      assert.equal(req.url, bindings.ACCESS_ISSUER + "/cdn-cgi/access/certs");
      return Response.json({ keys: [jwk] });
    },
    modules: true,
    scriptPath: "dist/worker.js",
    compatibilityDate: "2026-06-01",
    r2Buckets: ["STORE"],
    kvNamespaces: ["OAUTH_KV"],
    compatibilityFlags: ["global_fetch_strictly_public"],
    bindings: { ...bindings, ...extra },
  });
  await mf.ready;
  const request = fetch;
  const client = new Client({ name: "tests", version: "1" });
  t.after(async () => {
    await client.close();
    await mf.dispose();
  });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(origin + "/mcp"), {
      fetch: request,
      requestInit: { headers: { Authorization: "Bearer token" } },
    }),
  );
  const call = async (name, args = {}, error = false) => {
    const r = await client.callTool({ name, arguments: args });
    assert.equal(!!r.isError, error, r.content[0].text);
    return r.structuredContent;
  };
  assert.ok((await client.listTools()).tools.length >= 10);
  await call("create_app", { ...app, name: "Example" });
  return { call, request, mf, client };
}

test("MCP advertises Feather Publisher and a public icon", async (t) => {
  const { client, request } = await setup(t);
  const info = client.getServerVersion();
  assert.equal(info.name, "feather-publisher");
  assert.equal(info.title, "Feather Publisher");
  assert.match(info.description, /iOS apps/);
  assert.equal(
    info.websiteUrl,
    "https://github.com/tarqd/workers-altstore-repo",
  );
  const [icon] = info.icons;
  assert.equal(icon.src, origin + "/icon.png");
  const response = await request(icon.src);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), icon.mimeType);
  const png = Buffer.from(await response.arrayBuffer());
  assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
  assert.deepEqual(icon.sizes, [
    png.readUInt32BE(16) + "x" + png.readUInt32BE(20),
  ]);
  assert.equal((await request(origin + "/source.json")).status, 404);
});

test("Feather feed, access controls and release lifecycle", async (t) => {
  const { call, request } = await setup(t);
  const { url } = await call("get_source_url");
  const feed = async () => (await (await request(url)).json()).apps;
  assert.deepEqual(await feed(), []);
  assert.equal((await request(origin + "/mcp")).status, 401);
  assert.equal((await request(origin + "/s/x/source.json")).status, 404);
  await call("update_app", { ...app, iconURL: "http://example.com" }, true);
  await call("update_app", { ...app, name: "Updated" });
  for (const version of ["1", "2"]) {
    const ticket = await call("prepare_upload", { ...app, size: data.length });
    const args = {
      ...app,
      uploadId: ticket.uploadId,
      version,
      buildVersion: "1",
    };
    await call("publish_release", args, true);
    const put = (body) => request(ticket.url, { method: "PUT", body });
    assert.equal((await put("oops")).status, 400);
    assert.equal((await put(data)).status, 200);
    assert.equal((await put(data)).status, 412);
    await call("publish_release", args);
    await call("publish_release", args);
  }
  const [a] = await feed();
  assert.equal(a.name, "Updated");
  assert.equal(a.version, "2");
  assert.equal(a.versions.length, 2);
  assert.equal(a.downloadURL, a.versions[0].downloadURL);
  assert.equal((await request(a.iconURL)).status, 200);
  assert.equal(
    (await request(a.downloadURL, { method: "HEAD" })).headers.get(
      "content-length",
    ),
    "8",
  );
  const range = await request(a.downloadURL, {
    headers: { Range: "bytes=4-" },
  });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), "test");
  assert.deepEqual(
    Buffer.from(await (await request(a.downloadURL)).arrayBuffer()),
    data,
  );
  const { releases } = (await call("get_repository")).apps[0];
  const first = { ...app, releaseId: releases[1].releaseId };
  await call("update_release", { ...first, localizedDescription: "New notes" });
  await call("promote_release", first);
  assert.equal((await feed())[0].versionDescription, "New notes");
  await call("delete_release", first);
  assert.equal((await request(a.versions[1].downloadURL)).status, 404);
  await call("update_app", { ...app, hidden: true });
  assert.equal((await request(a.downloadURL)).status, 404);
  await call("delete_app", app);
  assert.equal((await call("delete_unused_uploads")).purged, 0);
  assert.deepEqual((await call("get_repository")).apps, []);
});

test("direct S3 binds size and prevents overwrite", async (t) => {
  const { call } = await setup(t, {
    R2_ACCESS_KEY_ID: "test",
    R2_SECRET_ACCESS_KEY: "secret",
    S3_BUCKET_URL: "https://test.r2.cloudflarestorage.com/bucket",
  });
  const ticket = await call("prepare_upload", { ...app, size: 8 });
  const params = new URL(ticket.url).searchParams;
  assert.equal(params.get("X-Amz-Expires"), "1800");
  assert.equal(
    params.get("X-Amz-SignedHeaders"),
    "content-length;host;if-none-match",
  );
});

test("multipart stream to R2", async (t) => {
  const { call, request } = await setup(t);
  const size = 64 * 1024 * 1024 + 1;
  const ticket = await call("prepare_upload", { ...app, size });
  const parts = [];
  const body = Buffer.alloc(ticket.partSize);
  data.copy(body);
  for (const chunk of [body, Buffer.from("x")]) {
    const r = await request(ticket.url + "?partNumber=" + (parts.length + 1), {
      method: "PUT",
      body: chunk,
    });
    assert.equal(r.status, 200);
    parts.push(await r.json());
  }
  assert.equal(
    (await request(ticket.url, { method: "POST", body: JSON.stringify(parts) }))
      .status,
    200,
  );
  const r = await call("publish_release", {
    ...app,
    uploadId: ticket.uploadId,
    version: "1",
    buildVersion: "1",
  });
  assert.equal(r.size, size);
});

import { randomBytes, createHash } from "node:crypto";

for (const [label, redirect_uri, metadataURL] of [
  ["ChatGPT", "https://chatgpt.com/connector_platform_oauth_redirect"],
  ["Claude", hostedCallback],
  ["Claude", hostedCallback, hostedClient],
  ["Claude Code", "http://localhost:3118/callback", codeClient],
  ["Claude Code", "http://127.0.0.1:51234/callback", codeClient],
]) {
  test(
    label +
      " OAuth " +
      (metadataURL ? "metadata" : "registration") +
      " " +
      redirect_uri +
      " approval, PKCE, tools and refresh",
    async (t) => {
      await setup(t);
      const endpoint = origin + "/mcp";
      const resp = await fetch(endpoint);
      assert.equal(resp.status, 401);
      const discovery = resp.headers
        .get("www-authenticate")
        .match(/resource_metadata="([^"]+)"/)[1];
      const resource = await (await fetch(discovery)).json();
      assert.equal(resource.resource, endpoint);
      const meta = await (
        await fetch(origin + "/.well-known/oauth-authorization-server")
      ).json();

      const register = (uri) =>
        fetch(meta.registration_endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            client_name: label,
            redirect_uris: [uri],
            token_endpoint_auth_method: "none",
            grant_types: ["authorization_code", "refresh_token"],
          }),
        });
      assert.equal((await register("https://invalid.example/")).status, 400);
      const client_id =
        metadataURL || (await (await register(redirect_uri)).json()).client_id;
      assert.ok(client_id);
      const code_verifier = randomBytes(32).toString("base64url");
      const code_challenge = createHash("sha256")
        .update(code_verifier)
        .digest("base64url");
      const params = {
        client_id,
        redirect_uri,
        code_challenge,
        code_challenge_method: "S256",
        resource: endpoint,
        scope: "repo:manage offline_access",
        response_type: "code",
        state: "my-random-state",
      };
      const url =
        meta.authorization_endpoint + "?" + new URLSearchParams(params);
      const header = "Cf-Access-Jwt-Assertion";
      const jwt = await assertion();
      assert.equal((await fetch(url)).status, 403);
      for (const invalid of [
        { aud: "another-app" },
        { iss: "https://other.example" },
        { email: "visitor@example.org" },
        { exp: 1 },
        { type: "org" },
      ]) {
        assert.equal(
          (
            await fetch(url, {
              headers: { [header]: await assertion(invalid) },
            })
          ).status,
          403,
        );
      }
      const consent = await fetch(url, { headers: { [header]: jwt } });
      const html = await consent.text();
      assert.equal(consent.status, 200, html);
      assert.ok(html.includes("Allow " + label + " to manage"));
      assert.ok(
        consent.headers
          .get("content-security-policy")
          .includes(new URL(redirect_uri).origin),
      );
      for (const [client_id, redirect_uri] of [
        ["https://claude.ai.invalid.example/file", hostedCallback],
        [hostedClient, "https://claude.ai/api/mcp/auth_callback/other"],
        [hostedClient, "http://localhost:3118/callback"],
        [codeClient, "http://example.org:3118/callback"],
        [codeClient, "http://127.0.0.1:3118/other"],
      ]) {
        const bad =
          meta.authorization_endpoint +
          "?" +
          new URLSearchParams({ ...params, client_id, redirect_uri });
        assert.equal(
          (await fetch(bad, { headers: { [header]: jwt } })).status,
          400,
        );
      }
      const approve = (token, decision = "allow", from = origin) =>
        fetch(url, {
          method: "POST",
          redirect: "manual",
          headers: { Origin: from, [header]: token },
          body: new URLSearchParams({ decision }),
        });
      assert.equal((await approve("wrong")).status, 403);
      assert.equal(
        (await approve(jwt, "allow", "https://example.com")).status,
        403,
      );
      assert.match(
        (await approve(jwt, "deny")).headers.get("location"),
        /access_denied/,
      );
      const accepted = await approve(jwt);
      assert.equal(accepted.status, 303);
      assert.ok(
        accepted.headers.get("location").startsWith(redirect_uri + "?"),
      );
      const result = new URL(accepted.headers.get("location")).searchParams;
      assert.equal(result.get("state"), params.state);
      const token = async (fields) => {
        const r = await fetch(meta.token_endpoint, {
          method: "POST",
          body: new URLSearchParams({
            client_id,
            resource: endpoint,
            ...fields,
          }),
        });
        const data = await r.json();
        assert.equal(r.status, 200, data.error_description);
        return data;
      };
      const first = await token({
        grant_type: "authorization_code",
        code: result.get("code"),
        code_verifier,
        redirect_uri,
      });
      const checkToken = async (bearer) => {
        const r = await fetch(endpoint, {
          method: "POST",
          headers: {
            Authorization: "Bearer " + bearer,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
        });
        assert.equal(r.status, 200);
        assert.ok((await r.json()).result.tools.length >= 12);
      };
      await checkToken(first.access_token);
      const refreshed = await token({
        grant_type: "refresh_token",
        refresh_token: first.refresh_token,
      });
      await checkToken(refreshed.access_token);
    },
  );
}
