import { test } from "node:test";
import assert from "node:assert/strict";
import { Miniflare } from "miniflare";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const origin = "http://127.0.0.1:18962";
const bindings = {
  ORIGIN: origin,
  ADMIN_TOKEN: "token",
  OWNER_PASSWORD: "test-password",
  READ_KEY: "read",
  UPLOAD_KEY: "upload",
};
const bundleIdentifier = "org.test.app";
const app = { bundleIdentifier };
const data = Buffer.from("PK\x03\x04test");
async function setup(t, extra = {}) {
  const mf = new Miniflare({
    port: 18962,
    host: "127.0.0.1",
    cf: false,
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
  return { call, request, mf };
}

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

test("ChatGPT registration, owner approval, PKCE, MCP calls and refresh", async (t) => {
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
  const redirect_uri = "https://chatgpt.com/connector_platform_oauth_redirect";
  const register = (uri) =>
    fetch(meta.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "ChatGPT",
        redirect_uris: [uri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
      }),
    });
  assert.equal((await register("https://invalid.example/")).status, 400);
  const registered = await register(redirect_uri);
  const { client_id } = await registered.json();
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
  const url = meta.authorization_endpoint + "?" + new URLSearchParams(params);
  const consent = await fetch(url);
  assert.equal(consent.status, 200, await consent.text());
  const approve = (password, decision = "allow", from = origin) =>
    fetch(url, {
      method: "POST",
      redirect: "manual",
      headers: { Origin: from },
      body: new URLSearchParams({ decision, password }),
    });
  assert.equal((await approve("wrong")).status, 403);
  assert.equal(
    (await approve(bindings.OWNER_PASSWORD, "allow", "https://example.com"))
      .status,
    403,
  );
  assert.match(
    (await approve("", "deny")).headers.get("location"),
    /access_denied/,
  );
  const accepted = await approve(bindings.OWNER_PASSWORD);
  assert.equal(accepted.status, 303);
  const result = new URL(accepted.headers.get("location")).searchParams;
  assert.equal(result.get("state"), params.state);
  const token = async (fields) => {
    const r = await fetch(meta.token_endpoint, {
      method: "POST",
      body: new URLSearchParams({ client_id, resource: endpoint, ...fields }),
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
});
