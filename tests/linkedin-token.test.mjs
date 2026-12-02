import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { createOAuthSetupServer } from "../scripts/linkedin-token.mjs";

test("local OAuth helper validates state and exchanges once directly with LinkedIn", async t => {
  let exchangeCount = 0;
  const server = createOAuthSetupServer(async (url, options) => {
    exchangeCount++;
    assert.equal(url, "https://www.linkedin.com/oauth/v2/accessToken");
    assert.equal(options.redirect, "error");
    assert.equal(options.body.get("client_secret"), "dummy-secret");
    assert.equal(options.body.get("code"), "dummy-code");
    return Response.json({ access_token: "mock<&token" });
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const fetchLocal = (path, options) => fetch(`http://localhost:${port}${path}`, options);

  const form = await fetchLocal("/");
  const nonce = (await form.text()).match(/name="nonce" value="([^"]+)"/)[1];
  const body = new URLSearchParams({ nonce, clientId: "test-app", clientSecret: "dummy-secret" });
  assert.equal((await fetchLocal("/authorize", { method: "POST", body })).status, 403);
  const consent = await fetchLocal("/authorize", {
    method: "POST",
    headers: { Origin: `http://localhost:${port}` },
    body,
    redirect: "manual",
  });
  assert.equal(consent.status, 303);
  const location = new URL(consent.headers.get("location"));
  assert.equal(location.origin, "https://www.linkedin.com");
  assert.equal(location.searchParams.get("redirect_uri"), `http://localhost:${port}/login`);
  assert.equal(location.searchParams.get("scope"), "w_member_social openid profile");
  assert.equal(location.searchParams.get("client_secret"), null);
  assert.equal((await fetchLocal("/login?code=dummy-code&state=wrong")).status, 400);
  assert.equal(exchangeCount, 0);

  const callback = await fetchLocal(`/login?code=dummy-code&state=${location.searchParams.get("state")}`);
  assert.equal(callback.status, 200);
  assert.equal(callback.headers.get("cache-control"), "no-store");
  assert.match(await callback.text(), /mock&lt;&amp;token/);
  assert.equal(exchangeCount, 1);
});
