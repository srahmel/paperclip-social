import test from "node:test";
import assert from "node:assert/strict";
import { createTestHarness } from "@paperclipai/plugin-sdk/testing";
import manifest from "../dist/manifest.js";
import plugin from "../dist/worker.js";

const owner = { companyId: "company", actor: { type: "user", userId: "publisher" } };
const tokenRef = { type: "secret_ref", secretId: "2a4bfd6b-90ab-4fbf-8c0c-ba576b9aa542" };
const text = { commentary: "Post for the test" };
const identityUrl = "https://api.linkedin.com/v2/userinfo";
const postsUrl = "https://api.linkedin.com/rest/posts";
const initUrl = "https://api.linkedin.com/rest/images?action=initializeUpload";
const uploadUrl = "https://www.linkedin.com/dms-uploads/fake/uploaded-image/0?upload=temporary";
const png = { base64: "iVBORw0KGgo=", mime: "image/png", altText: "A sample image" };

async function setup(t, respond) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url, init });
    if (url === identityUrl) return Response.json({ sub: "member", name: "Example Member" });
    return respond(url, init);
  });
  const host = createTestHarness({ manifest, config: { publisherUserId: "publisher", linkedinToken: tokenRef } });
  t.mock.method(host.ctx.secrets, "resolve", async (ref, options) => {
    assert.deepEqual(ref, tokenRef);
    assert.deepEqual(options, { companyId: "company", configPath: "linkedinToken" });
    return "fixture-token";
  });
  await plugin.definition.setup(host.ctx);
  return { calls, handle: (key, params, actor = owner) => host.performAction(key, params, actor) };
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
