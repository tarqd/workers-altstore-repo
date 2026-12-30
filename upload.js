import { AwsV4Signer } from "aws4fetch";

export class InputError extends Error {}
export function check(condition, message) {
  if (!condition) throw new InputError(message);
}
const partSize = 64 * 1024 * 1024;
const ttl = 1800;
const encode = (value) => new TextEncoder().encode(value);

async function signature(env, ticket) {
  const key = await crypto.subtle.importKey(
    "raw",
    encode(env.UPLOAD_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encode(ticket)),
  ).toHex();
}

export async function prepare(env, bundleIdentifier, size) {
  const id = crypto.randomUUID();
  const key = "ipa/" + id + ".ipa";
  const expires = Date.now() + ttl * 1000;
  const result = {
    uploadId: id,
    method: "PUT",
    headers: {},
    expiresAt: new Date(expires).toISOString(),
    size,
  };
  const ticket = { bundleIdentifier, key, size, expires };
  if (env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY) {
    // Bind both the expected size and create-only precondition into the signature.
    result.headers = { "If-None-Match": "*", "Content-Length": String(size) };
    const signer = new AwsV4Signer({
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
      url: env.S3_BUCKET_URL + "/" + key + "?X-Amz-Expires=" + ttl,
      method: "PUT",
      headers: result.headers,
      service: "s3",
      region: "auto",
      signQuery: true,
      allHeaders: true,
    });
    result.url = (await signer.sign()).url.toString();
  } else {
    if (size > partSize) {
      ticket.multipart = (await env.STORE.createMultipartUpload(key)).uploadId;
      result.partSize = partSize;
      result.instructions =
        "Use upload.py, or PUT each part in order to url with ?partNumber=1,2,... then POST JSON array of {partNumber,etag} responses to url.";
    }
    result.url =
      env.ORIGIN + "/upload/" + id + "/" + (await signature(env, id));
  }
  await env.STORE.put("tickets/" + id, JSON.stringify(ticket));
  return result;
}

export async function resolveUpload(env, id, bundleIdentifier) {
  const ticket = await env.STORE.get("tickets/" + id);
  check(ticket, "Unknown upload");
  const { key, size, bundleIdentifier: owner, expires } = await ticket.json();
  check(owner === bundleIdentifier, "Upload belongs to a different app");
  check(
    Date.now() < expires + 86400000,
    "Publish within 24 hours of URL expiry",
  );
  const obj = await env.STORE.get(key, { range: { offset: 0, length: 4 } });
  check(obj && obj.size === size, "Upload incomplete or size mismatch");
  check(
    new Uint8Array(await obj.arrayBuffer()).toHex() === "504b0304",
    "Expected a ZIP/IPA header",
  );
  return { size, etag: obj.etag };
}

export async function upload(env, request, url, id, sig) {
  if ((await signature(env, id)) !== sig)
    return new Response(null, { status: 403 });
  const ticket = await env.STORE.get("tickets/" + id);
  if (!ticket) return new Response(null, { status: 404 });
  const { expires, key, size, multipart } = await ticket.json();
  if (expires <= Date.now()) return new Response(null, { status: 410 });
  const length = Number(request.headers.get("content-length"));
  if (!multipart) {
    check(request.method === "PUT" && length === size, "PUT exact file size");
    const obj = await env.STORE.put(key, request.body, {
      onlyIf: { etagDoesNotMatch: "*" },
    });
    return obj
      ? new Response(null, { headers: { etag: obj.httpEtag } })
      : new Response(null, { status: 412 });
  }
  const session = env.STORE.resumeMultipartUpload(key, multipart);
  const count = Math.ceil(size / partSize);
  if (request.method === "POST") {
    check(length > 0 && length < 32768, "Expected part receipts");
    const parts = await request.json();
    check(
      Array.isArray(parts) &&
        parts.length === count &&
        parts.every(
          (p, i) => p?.partNumber === i + 1 && typeof p.etag === "string",
        ),
      "Missing or unordered parts",
    );
    const obj = await session.complete(parts);
    return new Response(null, { headers: { etag: obj.httpEtag } });
  }
  const part = Number(url.searchParams.get("partNumber"));
  check(
    request.method === "PUT" &&
      Number.isInteger(part) &&
      part >= 1 &&
      part <= count &&
      length === Math.min(partSize, size - (part - 1) * partSize),
    "Invalid part number or length",
  );
  return Response.json(await session.uploadPart(part, request.body));
}
