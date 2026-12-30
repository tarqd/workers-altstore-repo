import { check, prepare, resolveUpload } from "./upload.js";

const str = (maxLength = 250, pattern) => ({
  type: "string",
  minLength: 1,
  maxLength,
  pattern,
});
const https = str(2048, "^https://");
const bundleIdentifier = str(255, "^[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)+$");
const releaseId = str(36, "^[a-f0-9-]{36}$");
const app = { bundleIdentifier };
const release = { ...app, releaseId };
const common = {
  name: str(),
  subtitle: str(),
  iconURL: https,
  tintColor: str(7, "^#[0-9a-fA-F]{6}$"),
};
const metadata = {
  ...app,
  ...common,
  developerName: str(),
  localizedDescription: str(12000),
  screenshotURLs: { type: "array", items: https, maxItems: 20 },
  hidden: { type: "boolean" },
};
const notes = {
  localizedDescription: str(8000),
  minOSVersion: str(24, "^[0-9]+(\\.[0-9]+){0,2}$"),
};
const definitions = {
  delete_unused_uploads: [
    "Permanently purge unpublished or deleted IPAs and expired tickets older than 48 hours. Repeat with returned cursor until null.",
    { cursor: str(4096) },
  ],
  get_repository: [
    "Read source settings, apps, releases and revision. Optional bundleIdentifier filters to one app.",
    app,
  ],
  get_source_url: [
    "Reveal private Feather subscription URL. Share only with the owner.",
    {},
  ],
  update_repository: [
    "Patch source branding and description.",
    { ...common, description: str(8000), website: https },
  ],
  create_app: [
    "Create a draft, visible after its first release. Default icon provided.",
    metadata,
    ["bundleIdentifier", "name"],
  ],
  update_app: [
    "Patch app details or hide/restore the app with hidden.",
    metadata,
    ["bundleIdentifier"],
  ],
  prepare_upload: [
    "Get a 30-minute signed URL for an IPA. Supply size in bytes. Transfer locally with upload.py or raw PUT with returned headers. Never put IPA bytes in a tool call.",
    { ...app, size: { type: "integer", minimum: 4, maximum: 5 * 1024 ** 3 } },
    ["bundleIdentifier", "size"],
  ],
  publish_release: [
    "Verify the upload and publish it as current. Use exact Info.plist values. Repeating the same upload is idempotent.",
    {
      ...app,
      uploadId: releaseId,
      version: str(80),
      buildVersion: str(80),
      ...notes,
    },
    ["bundleIdentifier", "uploadId", "version", "buildVersion"],
  ],
  update_release: [
    "Edit release notes or minimum iOS version.",
    { ...release, ...notes },
    ["bundleIdentifier", "releaseId"],
  ],
  promote_release: [
    "Make an existing release current without changing its original date.",
    release,
    ["bundleIdentifier", "releaseId"],
  ],
  delete_release: [
    "Remove release and revoke download. The next release becomes current.",
    release,
    ["bundleIdentifier", "releaseId"],
  ],
  delete_app: [
    "Remove an app and all releases from the repository.",
    app,
    ["bundleIdentifier"],
  ],
};
export const tools = Object.entries(definitions).map(
  ([name, [description, properties, required = []]]) => ({
    name,
    description,
    inputSchema: {
      type: "object",
      properties,
      required,
      additionalProperties: false,
    },
    securitySchemes: [{ type: "oauth2", scopes: ["repo:manage"] }],
    _meta: { securitySchemes: [{ type: "oauth2", scopes: ["repo:manage"] }] },
    annotations: {
      readOnlyHint: name.startsWith("get_"),
      destructiveHint: name.startsWith("delete_"),
    },
  }),
);

function validate(v, s, k) {
  check(s, "Unexpected field " + k);
  if (s.type === "array") {
    check(Array.isArray(v) && v.length <= s.maxItems, "Invalid " + k);
    for (const item of v) validate(item, s.items, k);
  } else if (s.type === "integer") {
    check(
      Number.isSafeInteger(v) && v >= s.minimum && v <= s.maximum,
      "Invalid " + k,
    );
  } else if (s.type === "string") {
    check(
      typeof v === "string" &&
        v.trim() &&
        v.length <= s.maxLength &&
        (!s.pattern || new RegExp(s.pattern).test(v)),
      "Invalid " + k,
    );
    if (s === https)
      check(URL.canParse(v) && !/[\s\\]/.test(v), "Invalid HTTPS URL");
  } else check(typeof v === s.type, "Invalid " + k);
}

const catalogKey = "catalog.json";
export async function load(env) {
  const file = await env.STORE.get(catalogKey);
  const data = file
    ? await file.json()
    : {
        revision: 0,
        source: {
          name: "Personal Apps",
          identifier: new URL(env.ORIGIN).hostname,
        },
        apps: [],
      };
  return { data, etag: file?.etag };
}

export const base = (env) => env.ORIGIN + "/s/" + env.READ_KEY;

export function feed(env, data) {
  return {
    ...data.source,
    apps: data.apps
      .filter((a) => !a.hidden && a.releases.length)
      .map(({ hidden, releases, ...app }) => {
        const versions = releases.map(({ releaseId, etag, ...v }) => ({
          ...v,
          downloadURL: base(env) + "/" + releaseId + ".ipa",
        }));
        const {
          version,
          buildVersion,
          date,
          localizedDescription,
          downloadURL,
          size,
        } = versions[0];
        return {
          iconURL: base(env) + "/icon.png",
          ...app,
          versions,
          version,
          buildVersion,
          versionDate: date,
          versionDescription: localizedDescription,
          downloadURL,
          size,
        };
      }),
  };
}

export async function call(env, name, args) {
  const schema = tools.find((t) => t.name === name)?.inputSchema;
  check(schema, "Unknown tool");
  check(
    args && typeof args === "object" && !Array.isArray(args),
    "Expected object",
  );
  for (const k of schema.required)
    check(Object.hasOwn(args, k), "Missing " + k);
  for (const [k, v] of Object.entries(args))
    validate(v, Object.hasOwn(schema.properties, k) && schema.properties[k], k);
  if (name === "get_source_url") return { url: base(env) + "/source.json" };
  if (name === "delete_unused_uploads") {
    const page = await env.STORE.list({
      prefix: "tickets/",
      limit: 100,
      cursor: args.cursor,
    });
    const cutoff = Date.now() - 48 * 3600000;
    const ids = page.objects
      .filter((o) => o.uploaded.getTime() < cutoff)
      .map((o) => o.key.slice(8));
    // A ticket becomes unpublishable well before collection. Read references after listing.
    const { data } = await load(env);
    const referenced = new Set(
      data.apps.flatMap((a) => a.releases.map((r) => r.releaseId)),
    );
    const unused = ids.filter((id) => !referenced.has(id));
    if (unused.length)
      await env.STORE.delete(
        unused.flatMap((id) => ["tickets/" + id, "ipa/" + id + ".ipa"]),
      );
    return { purged: unused.length, cursor: page.cursor ?? null };
  }
  const { data, etag } = await load(env);
  const { apps } = data;
  const { bundleIdentifier: id, releaseId, uploadId, ...fields } = args;
  const target = apps.find((a) => a.bundleIdentifier === id);
  if (id && name !== "create_app") check(target, "App not found");
  const item = target?.releases.find((v) => v.releaseId === releaseId);
  if (releaseId) check(item, "Release not found");
  let result = {};
  switch (name) {
    case "get_repository":
      return target ? { ...data, apps: [target] } : data;
    case "update_repository":
      Object.assign(data.source, fields);
      break;
    case "create_app":
      check(!target, "App already exists");
      apps.push({ ...args, releases: [] });
      break;
    case "update_app":
      Object.assign(target, fields);
      break;
    case "delete_app":
      apps.splice(apps.indexOf(target), 1);
      break;
    case "prepare_upload":
      return prepare(env, id, args.size);
    case "publish_release": {
      const existing = target.releases.find((v) => v.releaseId === uploadId);
      if (existing) {
        check(
          existing.version === args.version &&
            existing.buildVersion === args.buildVersion,
          "Already published with different metadata",
        );
        return existing;
      }
      check(
        !target.releases.some(
          (v) =>
            v.version === args.version && v.buildVersion === args.buildVersion,
        ),
        "Duplicate version and build",
      );
      const blob = await resolveUpload(env, uploadId, id);
      result = {
        releaseId: uploadId,
        ...fields,
        ...blob,
        date: new Date().toISOString(),
      };
      target.releases.unshift(result);
      break;
    }
    case "update_release":
      Object.assign(item, fields);
      break;
    case "delete_release":
    case "promote_release":
      target.releases.splice(target.releases.indexOf(item), 1);
      if (name === "promote_release") target.releases.unshift(item);
      break;
  }
  data.revision++;
  // Serialize edits across isolates. Never overwrite a concurrent successful mutation.
  const saved = await env.STORE.put(catalogKey, JSON.stringify(data), {
    onlyIf: etag ? { etagMatches: etag } : { etagDoesNotMatch: "*" },
  });
  check(saved, "Concurrent edit. Refresh and retry.");
  return { revision: data.revision, ...result };
}
