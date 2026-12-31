# Feather Publisher

A personal Feather source and stateless, Streamable HTTP MCP service hosted in one Cloudflare Worker. A private R2 bucket holds the catalogue, upload tickets, and IPAs. The service distributes builds. Signing and installation happen in Feather.

## First release

Use Python 3.9+ with the standard library. Keep publish.py and upload.py together. Set FEATHER_TOKEN in the shell or inject it from your secret manager. For example, in Bash:

```bash
read -rsp 'Feather bearer token: ' FEATHER_TOKEN
export FEATHER_TOKEN
python3 publish.py /path/to/App.ipa --notes "First release"
```

This reads the bundle ID, name, version, build and minimum OS locally. It creates an app on first publication, uses a built-in PNG by default, and preserves existing app details on updates. Pass --icon https://example.com/icon.png to set a custom icon. Increment the build number before reusing a version. Use FEATHER_MCP_URL to override the default endpoint.

In Feather, open Sources, add a source and paste the secret source.json link from the access file. Add it **after publishing**. [Feather's decoder](https://github.com/khcrysalis/Feather/blob/dcd33d8/AltSourceKit/Sources/AltSourceKit/Models/ASRepository.swift) requires a nonempty apps array and an icon URL. The first element in versions is current. Promoting a version changes the feed order and cannot force a device downgrade.

## Connect the agent

### Claude

In [Claude Connectors](https://claude.ai/customize/connectors), add a custom connector using `https://alt-publisher.tarq.workers.dev/mcp`. Leave the OAuth client ID and secret empty for automatic discovery. Sign in with Cloudflare Access and approve the connection. If you tried connecting before Claude support was enabled, start a new authentication attempt.

The Worker supports [Client ID Metadata Documents (CIMD)](https://claude.com/docs/connectors/building/authentication) for Claude. Hosted Claude returns to `https://claude.ai/api/mcp/auth_callback`. Claude Code uses its [native client metadata](https://claude.ai/oauth/claude-code-client-metadata) and a loopback callback on localhost or 127.0.0.1. The OAuth provider verifies the metadata and registered redirect URI. Dynamic registration is also available for hosted Claude.

### ChatGPT

Create a custom app in ChatGPT's Apps settings with developer mode enabled. Set the MCP server URL to https://alt-publisher.tarq.workers.dev/mcp and select OAuth. Use automatic client registration. Leave client credentials blank. Sign in through Cloudflare Access using the authorized Cloudflare account, then select **Allow access** on the Feather Publisher approval page. Reconnect any ChatGPT app previously authorized with the owner password.

### Cloudflare Access for Claude and ChatGPT

For passkey enrollment, select **Sign in with a passkey**, then **Don't have a passkey? Set one up**. Verify with Cloudflare, name and save the passkey, then return to sign in. See [Cloudflare's enrollment instructions](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/passkeys/).

Cloudflare Access protects only the browser endpoint /authorize. Configure a self-hosted Access application for that exact hostname and path with a 720-hour session, Cloudflare and Passkeys login methods, and a single Allow policy for the owner email. The Worker verifies the signed Access application token, issuer, audience, expiration and email before showing or processing consent. The Worker serves OAuth discovery, registration, MCP requests, token refresh, uploads and subscription links independently.

Both clients use OAuth with PKCE S256. The repo:manage permission grants full management, including deletion and reading the private source URL. The Access application session and the OAuth grant each last up to 30 days from their respective start times. OAuth access tokens last one hour and refresh automatically. Reconnect when the grant expires. Signing out of the browser or revoking a Cloudflare Access session does not revoke an existing OAuth grant. To cut off an existing connection, revoke its OAuth grant or disconnect the app. Changing OWNER_EMAIL or ACCESS_AUD in the Worker invalidates authorization from prior grants.

### Codex

With FEATHER_TOKEN set in the environment where Codex runs:

```bash
codex mcp add feather --url https://alt-publisher.tarq.workers.dev/mcp --bearer-token-env-var FEATHER_TOKEN
```

Codex and other bearer clients can use the same Streamable HTTP endpoint with the management token. Keep the management token in client configuration. Anyone with the source link can read all visible apps and download their releases. Do not submit it to public validators or mirrors.

### Publish with an MCP agent

1. Run `python3 upload.py App.ipa` on the build machine for metadata. Never send the IPA, base64, or archive contents to an LLM.
2. Use get_repository and, if necessary, create_app with bundleIdentifier and name. Metadata can include developerName, iconURL, subtitle, localizedDescription, screenshotURLs, and tintColor.
3. Call prepare_upload with bundleIdentifier and size in bytes. Treat the returned URL as a secret. Pass the structured result as a local JSON file to `python3 upload.py App.ipa ticket.json` or use a dash for stdin. This transfer needs no MCP management credentials. The uploader needs file access and outbound HTTPS. A chat-only agent can hand off the ticket to the build machine.
4. Call publish_release with bundleIdentifier, uploadId, version, buildVersion and optionally minOSVersion and localizedDescription (notes). Check get_repository before retrying a failed request. Reusing a successful upload ID with matching version/build returns the release. Fetch get_source_url only when the owner needs the link.

The default signed URL lasts 30 minutes. For files up to 64 MiB, use an ordinary HTTPS PUT with the exact Content-Length, e.g. `curl --fail --upload-file App.ipa "$UPLOAD_URL"`. For larger files the helper uploads 64 MiB parts to R2 via the Worker, then posts the ordered part receipts. The maximum declared size is 5 GiB. Complete publication within 24 hours of ticket expiry. A lost or expired ticket can be replaced with a new upload. The server checks app ownership, size and the ZIP signature and pins the resulting R2 ETag. The operator remains responsible for IPA authenticity and correct metadata.

### Management

- update_repository edits source branding. update_app patches app metadata. Set hidden to true to revoke downloads without losing release history.
- update_release edits notes and minimum OS. promote_release moves a release to the front. Use the releaseId from get_repository.
- delete_release and delete_app immediately delist entries and revoke their download paths. delete_unused_uploads permanently collects unreferenced binaries and tickets older than 48 hours. Repeat with the returned cursor until null. Incomplete multipart uploads follow R2's lifecycle rules.
- Catalogue writes use conditional ETags. After a conflicting edit, refresh the repository before retrying. This single JSON catalogue is intended for a personal library.

## Maintenance

Run `npm ci && npm test` on Node 24. Tests start Miniflare on loopback port 18962 and use the official MCP client. Run `npm run build` to bundle dist/worker.js. Deploy as a Cloudflare ES module Worker using compatibility date 2026-06-01 and the global_fetch_strictly_public compatibility flag, with the following bindings. Preserve existing secrets on updates.

| Binding | Value |
| --- | --- |
| STORE | Private R2 bucket alt-publisher |
| ORIGIN | https://alt-publisher.tarq.workers.dev without trailing slash |
| OAUTH_KV | Dedicated KV namespace alt-publisher-oauth |
| OWNER_EMAIL | Exact email permitted by the Access application policy |
| ACCESS_ISSUER | HTTPS origin of your Cloudflare Access team without a trailing slash |
| ACCESS_AUD | Audience tag of the Access application covering /authorize |
| ADMIN_TOKEN | Independent random 32-byte hex secret for MCP |
| READ_KEY | Independent random 32-byte hex secret in the subscription path |
| UPLOAD_KEY | Independent random 32-byte hex secret for upload signatures |

Rotate secrets in the Worker settings. Changing READ_KEY requires re-adding the source in Feather. Changing ADMIN_TOKEN requires updating agent credentials. Changing UPLOAD_KEY invalidates pending Worker URLs.

For optional direct S3 uploads, set S3_BUCKET_URL to https://ACCOUNT_ID.r2.cloudflarestorage.com/alt-publisher and configure R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY as Worker secrets scoped to object read/write on this bucket only. The service then issues a SigV4 presigned PUT with mandatory Content-Length and If-None-Match headers. The Python helper handles these automatically. Direct S3 is optional and requires separate R2 credentials. Keep the bucket private in both modes.
