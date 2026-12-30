import { test } from "node:test";
import assert from "node:assert/strict";
import { Miniflare } from "miniflare";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const origin = "http://127.0.0.1:18962";
const bindings = {
  ORIGIN: origin,
  ADMIN_TOKEN: "token",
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
