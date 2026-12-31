import { oauth } from "./oauth.js";
import { call, tools, load, feed } from "./catalog.js";
import { InputError, upload } from "./upload.js";
import icon from "./icon.png";

const missing = () => new Response(null, { status: 404 });
const methods = (allow) =>
  new Response(null, { status: 405, headers: { Allow: allow } });

async function mcp(env, req) {
  if (req.headers.has("origin") && req.headers.get("origin") !== env.ORIGIN)
    return new Response(null, { status: 403 });
  if (req.method !== "POST") return methods("POST");
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    return new Response(null, { status: 415 });
  if (Number(req.headers.get("content-length")) > 131072)
    return new Response(null, { status: 413 });
  const message = await req.json().catch(() => null);
  const id = message?.id ?? null;
  const reply = (result) => Response.json({ jsonrpc: "2.0", id, result });
  const error = (code, message) =>
    Response.json({ jsonrpc: "2.0", id, error: { code, message } });
  if (!message) return error(-32700, "Parse error");
  const { method, params } = message;
  if (message.jsonrpc !== "2.0" || typeof method !== "string")
    return error(-32600, "Invalid request");
  if (id === null) return new Response(null, { status: 202 });
  switch (method) {
    case "initialize": {
      const supported = ["2025-11-25", "2025-06-18", "2025-03-26"];
      return reply({
        protocolVersion: supported.includes(params?.protocolVersion)
          ? params.protocolVersion
          : supported[0],
        capabilities: { tools: {} },
        serverInfo: {
          name: "feather-publisher",
          title: "Feather Publisher",
          description:
            "Publish iOS apps to your private Feather repository, update app listings, and roll back releases.",
          version: "1.0.0",
          websiteUrl: "https://github.com/tarqd/workers-altstore-repo",
          icons: [
            {
              src: env.ORIGIN + "/icon.png",
              mimeType: "image/png",
              sizes: ["128x128"],
            },
          ],
        },
      });
    }
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools });
    case "tools/call":
      try {
        const data = await call(env, params?.name, params?.arguments ?? {});
        return reply({
          content: [{ type: "text", text: JSON.stringify(data) }],
          structuredContent: data,
        });
      } catch (e) {
        return reply({
          isError: true,
          content: [
            {
              type: "text",
              text:
                e instanceof InputError
                  ? e.message
                  : "Storage request failed. Check repository before retrying.",
            },
          ],
        });
      }
    default:
      return error(-32601, "Method not found");
  }
}

async function read(env, req, path) {
  if (req.method !== "GET" && req.method !== "HEAD")
    return methods("GET, HEAD");
  if (path === "icon.png")
    return new Response(Uint8Array.fromBase64(icon), {
      headers: { "Content-Type": "image/png" },
    });
  const { data } = await load(env);
  if (path === "source.json") return Response.json(feed(env, data));
  if (!/^[0-9a-f-]{36}\.ipa$/.test(path)) return missing();
  const release = data.apps
    .filter((a) => !a.hidden)
    .flatMap((a) => a.releases)
    .find((v) => v.releaseId + ".ipa" === path);
  if (!release) return missing();
  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Content-Disposition": 'attachment; filename="' + path + '"',
    "Content-Length": String(release.size),
    ETag: '"' + release.etag + '"',
  });
  if (req.method === "HEAD") return new Response(null, { headers });
  const range = req.headers.get("Range");
  let options = {};
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    const start = m?.[1]
      ? Number(m[1])
      : Math.max(0, release.size - Number(m?.[2]));
    const end =
      m?.[1] && m[2]
        ? Math.min(Number(m[2]), release.size - 1)
        : release.size - 1;
    if (!m || !(start <= end))
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": "bytes */" + release.size },
      });
    options.range = { offset: start, length: end - start + 1 };
    headers.set(
      "Content-Range",
      "bytes " + start + "-" + end + "/" + release.size,
    );
    headers.set("Content-Length", String(end - start + 1));
  }
  const file = await env.STORE.get("ipa/" + path, {
    ...options,
    onlyIf: { etagMatches: release.etag },
  });
  if (!file?.body) return missing();
  return new Response(file.body, { status: range ? 206 : 200, headers });
}

async function route(req, env, ctx) {
  const url = new URL(req.url);
  if (url.origin !== env.ORIGIN) return missing();
  // MCP clients fetch this static icon without the private subscription URL.
  if (url.pathname === "/icon.png") return read(env, req, "icon.png");
  if (
    url.pathname === "/mcp" &&
    env.ADMIN_TOKEN &&
    req.headers.get("authorization") === "Bearer " + env.ADMIN_TOKEN
  )
    return mcp(env, req);
  if (
    url.pathname === "/mcp" ||
    url.pathname === "/authorize" ||
    url.pathname.startsWith("/.well-known/") ||
    url.pathname.startsWith("/oauth/")
  )
    return oauth(env.ORIGIN, mcp).fetch(req, env, ctx);
  const put = /^\/upload\/([a-f0-9-]{36})\/([a-f0-9]{64})$/.exec(url.pathname);
  if (put && env.UPLOAD_KEY) return upload(env, req, url, put[1], put[2]);
  const prefix = "/s/" + env.READ_KEY + "/";
  if (env.READ_KEY && url.pathname.startsWith(prefix))
    return read(env, req, url.pathname.slice(prefix.length));
  return missing();
}

export default {
  async fetch(req, env, ctx) {
    try {
      const original = await route(req, env, ctx);
      const response = new Response(original.body, original);
      response.headers.set("Cache-Control", "private, no-store");
      response.headers.set("X-Robots-Tag", "noindex");
      if (!response.headers.has("Referrer-Policy"))
        response.headers.set("Referrer-Policy", "no-referrer");
      return response;
    } catch (e) {
      return e instanceof InputError
        ? new Response(e.message, { status: 400 })
        : new Response(null, { status: 500 });
    }
  },
};
