import test from "node:test";
import assert from "node:assert/strict";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
const build = process.env.PAPERCLIP_SOCIAL_TEST_BUILD || "../dist";
const { default: manifest } = await import(`${build}/manifest.js`);
const { default: plugin } = await import(`${build}/worker.js`);

const owner = { companyId: "company", actor: { type: "user", userId: "publisher" } };
const tokenRef = { type: "secret_ref", secretId: "2a4bfd6b-90ab-4fbf-8c0c-ba576b9aa542" };
const text = { commentary: "Post for the test" };
const identityUrl = "https://api.linkedin.com/v2/userinfo";
const postsUrl = "https://api.linkedin.com/rest/posts";
const initUrl = "https://api.linkedin.com/rest/images?action=initializeUpload";
const uploadUrl = "https://www.linkedin.com/dms-uploads/fake/uploaded-image/0?upload=temporary";
const png = { base64: "iVBORw0KGgo=", mime: "image/png", altText: "A sample image" };

async function setup(t, respond, config = {}) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    if (url === identityUrl) return Response.json({ sub: "member", name: "Example Member" });
    return respond(url, init);
  });
  const host = createTestHarness({ manifest, config: { publisherUserId: "publisher", linkedinToken: tokenRef, ...config } });
  t.mock.method(host.ctx.secrets, "resolve", async (ref, options) => {
    assert.deepEqual(ref, tokenRef);
    assert.deepEqual(options, { companyId: "company", configPath: "linkedinToken" });
    return "fixture-token";
  });
  await plugin.definition.setup(host.ctx);
  return { calls, ctx: host.ctx, handle: (key, params, actor = owner) => host.performAction(key, params, actor),
    tool: (params, run) => host.executeTool("publish-task-post", params, run) };
}

test("only the configured human can preview, and changed drafts cannot publish", async t => {
  const { calls, handle } = await setup(t, () => assert.fail("Unexpected outbound write"));
  await assert.rejects(handle("preview", text, { companyId: "company", actor: { type: "agent" } }), /signed-in/);
  await assert.rejects(handle("preview", text, { companyId: "company", actor: { type: "user", userId: "someone-else" } }), /not configured/);
  assert.equal(calls.length, 0);
  const preview = await handle("preview", text);
  assert.equal(preview.member, "Example Member");
  await assert.rejects(handle("publish", { revision: preview.revision, commentary: "Changed draft" }), /exact version/);
  assert.ok(calls.every(call => call.url === identityUrl));
});

test("an approved image post goes directly to LinkedIn and duplicate clicks produce one post", async t => {
  const { calls, handle } = await setup(t, (url, init) => {
    assert.equal(init.redirect, "error");
    if (url === initUrl) {
      assert.equal(JSON.parse(init.body).initializeUploadRequest.owner, "urn:li:person:member");
      return Response.json({ value: { image: "urn:li:image:fixture", uploadUrl } });
    }
    if (url === uploadUrl) {
      assert.equal(init.method, "PUT");
      assert.deepEqual(Buffer.from(init.body), Buffer.from(png.base64, "base64"));
      return new Response(null, { status: 201 });
    }
    assert.equal(url, postsUrl);
    const body = JSON.parse(init.body);
    assert.equal(body.commentary, text.commentary);
    assert.equal(body.author, "urn:li:person:member");
    assert.deepEqual(body.content.media, { id: "urn:li:image:fixture", altText: png.altText });
    return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:123" } });
  });
  const draft = { ...text, image: png };
  const preview = await handle("preview", draft);
  assert.equal(calls.length, 1);
  const payload = { ...draft, revision: preview.revision };
  const result = await handle("publish", payload);
  assert.equal(result.url, "https://www.linkedin.com/feed/update/urn:li:share:123/");
  assert.deepEqual(await handle("publish", payload), result);
  assert.equal(calls.filter(call => call.url === postsUrl).length, 1);
});

test("an uncertain post is not retried", async t => {
  const { calls, handle } = await setup(t, () => { throw new Error("Network interrupted"); });
  const preview = await handle("preview", text);
  const payload = { ...text, revision: preview.revision };
  await assert.rejects(handle("publish", payload), /did not confirm/);
  assert.equal((await handle("preview", text)).status, "uncertain");
  await assert.rejects(handle("publish", payload), /cannot be submitted again/);
  assert.equal(calls.filter(call => call.url === postsUrl).length, 1);
});

test("a task post uses its own reviewed document and image and retains its publication link", async t => {
  const { calls, ctx, handle } = await setup(t, (url, init) => {
    if (url === initUrl) return Response.json({ value: { image: "urn:li:image:fixture", uploadUrl } });
    if (url === uploadUrl) return new Response(null, { status: 201 });
    assert.equal(url, postsUrl);
    assert.equal(JSON.parse(init.body).commentary, text.commentary);
    return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:456" } });
  });
  const issueId = "aaaaaaaa-1111-4111-8111-111111111111";
  const otherIssue = "bbbbbbbb-1111-4111-8111-111111111111";
  const attachment = { id: "image", issueId, contentType: png.mime, byteSize: 8, sha256: "test-hash", originalFilename: "preview.png" };
  let latestRevisionId = "first";
  t.mock.method(ctx.issues, "get", async (id, companyId) => ({ id, companyId }));
  t.mock.method(ctx.issues.documents, "list", async () => [{ key: "draft", title: "LinkedIn draft" }]);
  t.mock.method(ctx.issues.documents, "get", async () => ({ body: text.commentary, latestRevisionId }));
  t.mock.method(ctx.issues, "listAttachments", async id => id === issueId ? [attachment] : []);
  t.mock.method(ctx.issues, "getAttachmentContent", async () => ({
    attachmentId: attachment.id, sha256: attachment.sha256, contentType: png.mime, contentBase64: png.base64,
  }));
  const inputs = await handle("task-inputs", { issueId });
  assert.deepEqual(inputs.documents, [{ key: "draft", title: "LinkedIn draft" }]);
  assert.deepEqual(inputs.attachments, [{ id: attachment.id, name: "preview.png" }]);
  await assert.rejects(handle("task-inputs", { issueId }, { companyId: "company", actor: { type: "agent" } }), /signed-in/);
  const document = await handle("task-document", { issueId, documentKey: "draft" });
  const draft = { issueId, commentary: document.body, documentKey: "draft", documentVersion: document.version,
    attachmentId: attachment.id, altText: png.altText };
  await assert.rejects(handle("preview", { ...draft, issueId: otherIssue }), /attached to this task/);
  const review = await handle("preview", draft);
  assert.deepEqual(review.image, png);
  assert.ok(calls.every(call => call.url === identityUrl));
  latestRevisionId = "second";
  await assert.rejects(handle("publish", { ...draft, revision: review.revision }), /task document changed/);
  const fresh = { ...draft, documentVersion: (await handle("task-document", { issueId, documentKey: "draft" })).version };
  await assert.rejects(handle("publish", { ...fresh, revision: review.revision }), /exact version/);
  const next = await handle("preview", fresh);
  const publish = { ...fresh, revision: next.revision };
  const post = await handle("publish", publish);
  assert.equal((await handle("task-inputs", { issueId })).receipt.url, post.url);
  assert.equal((await handle("task-inputs", { issueId: otherIssue })).receipt, null);
  assert.equal((await handle("publish", publish)).url, post.url);
  assert.equal(calls.filter(call => call.url === postsUrl).length, 1);
});

test("an unexpected upload address never receives the image or token", async t => {
  const { calls, handle } = await setup(t, url => {
    assert.equal(url, initUrl);
    return Response.json({ value: { image: "urn:li:image:fixture", uploadUrl: "https://example.org/dms-uploads/rejected" } });
  });
  const draft = { ...text, image: png };
  const preview = await handle("preview", draft);
  await assert.rejects(handle("publish", { ...draft, revision: preview.revision }), /unexpected upload address/);
  assert.deepEqual(calls.map(call => call.url), [identityUrl, identityUrl, initUrl]);
});

test("a delegated agent publishes directly from its active task and reuses the saved receipt", async t => {
  let documentBody = text.commentary;
  const { calls, ctx, handle, tool } = await setup(t, (url, init) => {
    if (url === initUrl) return Response.json({ value: { image: "urn:li:image:fixture", uploadUrl } });
    if (url === uploadUrl) return new Response(null, { status: 201 });
    assert.equal(url, postsUrl);
    const body = JSON.parse(init.body);
    assert.equal(body.commentary, text.commentary);
    assert.equal(body.content.media.id, "urn:li:image:fixture");
    return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:789" } });
  }, { publisherAgentIds: "sina, klara" });
  const issueId = "aaaaaaaa-1111-4111-8111-111111111111";
  const run = { agentId: "sina", runId: "active-run", companyId: "company", projectId: "" };
  t.mock.method(ctx.issues, "get", async (id, companyId) => companyId === "company" ? ({
    id, companyId, assigneeAgentId: "sina", status: "in_progress", checkoutRunId: "active-run",
  }) : null);
  t.mock.method(ctx.issues.documents, "get", async () => ({ body: documentBody, latestRevisionId: "first" }));
  const attachment = { id: "image", issueId, contentType: png.mime, byteSize: 8, sha256: "test-hash" };
  t.mock.method(ctx.issues, "listAttachments", async () => [attachment]);
  t.mock.method(ctx.issues, "getAttachmentContent", async () => ({
    attachmentId: attachment.id, sha256: attachment.sha256, contentType: png.mime, contentBase64: png.base64,
  }));
  const draft = { issueId, documentKey: "linkedin-post", commentary: "Ignored caller copy" };
  const params = { ...draft, attachmentId: attachment.id, altText: png.altText };
  assert.match((await tool(params, { ...run, agentId: "unlisted" })).error, /no LinkedIn publishing delegation/);
  assert.match((await tool(params, { ...run, agentId: "klara" })).error, /active checkout run/);
  assert.match((await tool(params, { ...run, runId: "wrong-run" })).error, /active checkout run/);
  assert.match((await tool(params, { ...run, companyId: "elsewhere" })).error, /unavailable/);
  assert.match((await tool(draft, run)).error, /attached to this task/);
  assert.equal(calls.length, 0);
  const posted = await tool(params, run);
  assert.equal(posted.data.url, "https://www.linkedin.com/feed/update/urn:li:share:789/");
  documentBody = "An edited task document";
  assert.match((await tool(params, run)).content, /Already published/);
  assert.equal((await handle("task-inputs", { issueId })).receipt.url, posted.data.url);
  assert.equal(calls.filter(call => call.url === postsUrl).length, 1);
});

test("the configured publisher can edit or delete a task's confirmed LinkedIn post", async t => {
  const issueId = "aaaaaaaa-1111-4111-8111-111111111111";
  const target = { issueId, url: "https://www.linkedin.com/feed/update/urn:li:share:789/" };
  const { ctx, calls, handle } = await setup(t, (url, init) => {
    assert.equal(url, `${postsUrl}/urn%3Ali%3Ashare%3A789`);
    if (init.method === "POST") {
      assert.equal(init.headers["X-RestLi-Method"], "PARTIAL_UPDATE");
      assert.deepEqual(JSON.parse(init.body), { patch: { $set: { commentary: "Updated post" } } });
    } else {
      assert.equal(init.method, "DELETE");
      assert.equal(init.headers["X-RestLi-Method"], "DELETE");
    }
    return new Response(null, { status: 204 });
  });
  t.mock.method(ctx.issues, "get", async (id, companyId) => ({ id, companyId }));
  await ctx.state.set({ scopeKind: "company", scopeId: "company", stateKey: `task:${issueId}:publication` }, { url: target.url });
  await assert.rejects(handle("post-management", { ...target, url: target.url.replace("789", "123") }), /publication changed/);
  const original = await handle("post-management", target);
  await assert.rejects(handle("manage-published-post", { ...target, revision: original.revision, operation: "delete" }), /Confirm deletion/);
  assert.equal(calls.length, 0);
  const edited = await handle("manage-published-post", { ...target, revision: original.revision, operation: "edit", commentary: "Updated post" });
  assert.equal(edited.commentary, "Updated post");
  await assert.rejects(handle("manage-published-post", { ...target, revision: original.revision, operation: "delete", confirmDelete: true }), /saved post changed/);
  const deleted = await handle("manage-published-post", { ...target, revision: edited.revision, operation: "delete", confirmDelete: true });
  assert.equal(deleted.deleted, true);
  assert.equal((await handle("post-management", target)).deleted, true);
  assert.equal(calls.filter(call => call.url !== identityUrl).length, 2);
});

test("an agent cannot retry an uncertain task publication by editing its text", async t => {
  const { calls, ctx, tool } = await setup(t, () => { throw new Error("Network interrupted"); }, { publisherAgentIds: "sina", requireDelegatedImage: false });
  let body = text.commentary;
  const issueId = "aaaaaaaa-1111-4111-8111-111111111111";
  const run = { agentId: "sina", runId: "active-run", companyId: "company", projectId: "" };
  t.mock.method(ctx.issues, "get", async (id, companyId) => ({
    id, companyId, assigneeAgentId: run.agentId, status: "in_progress", executionRunId: run.runId,
  }));
  t.mock.method(ctx.issues.documents, "get", async () => ({ body }));
  const params = { issueId, documentKey: "linkedin-post" };
  assert.match((await tool(params, run)).error, /did not confirm/);
  body = "A different version";
  assert.match((await tool(params, run)).error, /did not confirm the prior attempt/);
  assert.equal(calls.filter(call => call.url === postsUrl).length, 1);
});

test("the authorized publisher connects through the HTTPS Paperclip page and can publish on return", async t => {
  const redirectUri = "https://paperclip.example.invalid/HUM/social";
  const config = {
    publisherUserId: "publisher",
    publisherAgentIds: "sina",
    requireDelegatedImage: false,
    linkedinClientId: "linkedin-app",
    linkedinClientSecret: tokenRef,
    linkedinRedirectUrl: redirectUri,
  };
  const host = createTestHarness({ manifest, config });
  let exchanges = 0;
  t.mock.method(host.ctx.secrets, "resolve", async (ref, options) => {
    assert.deepEqual(ref, tokenRef);
    assert.equal(options.configPath, "linkedinClientSecret");
    return "fixture-client-secret";
  });
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://www.linkedin.com/oauth/v2/accessToken") {
      exchanges++;
      assert.equal(init.redirect, "error");
      assert.equal(init.body.get("code"), "fixture-code");
      assert.equal(init.body.get("redirect_uri"), redirectUri);
      assert.equal(init.body.get("client_secret"), "fixture-client-secret");
      return Response.json({ access_token: "fixture-access-token", expires_in: 600 });
    }
    assert.equal(init.headers.Authorization, "Bearer fixture-access-token");
    if (url === identityUrl) return Response.json({ sub: "member", name: "Example Member" });
    assert.equal(url, postsUrl);
    return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:456" } });
  });
  await plugin.definition.setup(host.ctx);
  const action = (key, params = {}, actor = owner) => host.performAction(key, params, actor);
  assert.equal((await action("linkedin-connection")).status, "disconnected");
  await assert.rejects(action("linkedin-oauth-start", { pageUrl: redirectUri }, {
    companyId: "company", actor: { type: "agent" },
  }), /signed-in/);
  await assert.rejects(action("linkedin-oauth-start", { pageUrl: "https://wrong.example.invalid/HUM/social" }), /exact HTTPS/);
  const fromSettings = new URL((await action("linkedin-oauth-start", {
    pageUrl: "https://paperclip.example.invalid/HUM/company/settings/social",
  })).url);
  assert.equal(fromSettings.searchParams.get("redirect_uri"), redirectUri);
  await assert.rejects(action("linkedin-oauth-complete", {
    state: fromSettings.searchParams.get("state"), code: "fixture-code",
    pageUrl: "https://paperclip.example.invalid/HUM/company/settings/social",
  }), /exact HTTPS/);
  const link = new URL((await action("linkedin-oauth-start", { pageUrl: redirectUri })).url);
  assert.equal(link.origin, "https://www.linkedin.com");
  assert.equal(link.searchParams.get("redirect_uri"), redirectUri);
  assert.equal(link.searchParams.get("scope"), "w_member_social openid profile");
  assert.equal(link.searchParams.has("client_secret"), false);
  const params = { state: link.searchParams.get("state"), code: "fixture-code", pageUrl: redirectUri };
  await assert.rejects(action("linkedin-oauth-complete", { ...params, state: "x".repeat(43) }), /expired or was already used/);
  assert.equal(exchanges, 0);
  const result = await action("linkedin-oauth-complete", params);
  assert.equal(result.memberName, "Example Member");
  assert.equal(JSON.stringify(result).includes("fixture-access-token"), false);
  await assert.rejects(action("linkedin-oauth-complete", params), /expired or was already used/);
  assert.equal(exchanges, 1);
  const persisted = host.getState({ scopeKind: "company", scopeId: "company", stateKey: "oauth:connection:publisher" });
  assert.ok(persisted.value.ciphertext);
  assert.equal(JSON.stringify(persisted).includes("fixture-access-token"), false);
  assert.equal((await action("linkedin-connection")).status, "connected");
  const preview = await action("preview", text);
  assert.match((await action("publish", { ...text, revision: preview.revision })).url, /share:456/);
  const issueId = "aaaaaaaa-1111-4111-8111-111111111111";
  const run = { agentId: "sina", runId: "active-run", companyId: "company", projectId: "" };
  t.mock.method(host.ctx.issues, "get", async (id, companyId) => ({
    id, companyId, assigneeAgentId: run.agentId, status: "in_progress", executionRunId: run.runId,
  }));
  t.mock.method(host.ctx.issues.documents, "get", async () => ({ body: "A different post from the assigned agent" }));
  const delegated = await host.executeTool("publish-task-post", { issueId, documentKey: "linkedin-post" }, run);
  assert.match(delegated.data?.url ?? delegated.error, /share:456/);
  assert.equal(exchanges, 1);
});

test("an assigned agent renews an expired LinkedIn token when the app received a refresh token", async t => {
  const redirectUri = "https://paperclip.example.invalid/HUM/social";
  const host = createTestHarness({ manifest, config: {
    publisherUserId: "publisher", publisherAgentIds: "sina", linkedinClientId: "linkedin-app",
    requireDelegatedImage: false,
    linkedinClientSecret: tokenRef, linkedinRedirectUrl: redirectUri,
  } });
  const key = { scopeKind: "company", scopeId: "company", stateKey: "oauth:connection:publisher" };
  const issueId = "aaaaaaaa-1111-4111-8111-111111111111";
  const run = { agentId: "sina", runId: "active-run", companyId: "company", projectId: "" };
  let renewals = 0;
  t.mock.method(host.ctx.secrets, "resolve", async () => "fixture-client-secret");
  t.mock.method(host.ctx.issues, "get", async (id, companyId) => ({
    id, companyId, assigneeAgentId: run.agentId, status: "in_progress", checkoutRunId: run.runId,
  }));
  t.mock.method(host.ctx.issues.documents, "get", async () => ({ body: "Public content" }));
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://www.linkedin.com/oauth/v2/accessToken") {
      if (init.body.get("grant_type") === "authorization_code") {
        return Response.json({ access_token: "initial-access-token", expires_in: 600, refresh_token: "fixture-renewal-token", refresh_token_expires_in: 3600 });
      }
      assert.equal(init.body.get("grant_type"), "refresh_token");
      assert.equal(init.body.get("refresh_token"), "fixture-renewal-token");
      renewals++;
      return Response.json({ access_token: "renewed-access-token", expires_in: 700 });
    }
    if (url === identityUrl) return Response.json({ sub: "member", name: "Example Member" });
    assert.equal(url, postsUrl);
    assert.equal(init.headers.Authorization, "Bearer renewed-access-token");
    return new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:789" } });
  });
  await plugin.definition.setup(host.ctx);
  const begin = await host.performAction("linkedin-oauth-start", { pageUrl: redirectUri }, owner);
  await host.performAction("linkedin-oauth-complete", {
    state: new URL(begin.url).searchParams.get("state"), code: "fixture-code", pageUrl: redirectUri,
  }, owner);
  const connection = host.getState(key);
  assert.ok(connection.refresh.value.ciphertext);
  assert.equal(JSON.stringify(connection).includes("fixture-renewal-token"), false);
  await host.ctx.state.set(key, { ...connection, expiresAt: 0 });
  const result = await host.executeTool("publish-task-post", { issueId, documentKey: "linkedin-post" }, run);
  assert.match(result.data?.url ?? result.error, /share:789/);
  assert.equal(renewals, 1);
  assert.ok(host.getState(key).expiresAt > Date.now());
});
