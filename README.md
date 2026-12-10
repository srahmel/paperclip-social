# Paperclip Social

A self-hosted Paperclip plugin for publishing text and an optional PNG or JPEG directly to a personal LinkedIn profile. An authorized agent can publish from its assigned task. A separate composer supports manual publishing.

## Build and install

```sh
npm ci
npm run typecheck
npm test
```

Install the built repository directory in Paperclip’s Plugin Manager using its absolute path on the Paperclip server. The build includes the worker, manifest, the company settings page, and the task tab. Installation and account authorization are separate steps.

## Connect a personal LinkedIn profile

### Connect from Paperclip

1. Open [LinkedIn My Apps](https://www.linkedin.com/developers/apps) and enable **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect** for your app. Paperclip requests `w_member_social`, `openid`, and `profile`.
2. Open **Company settings → Paperclip Social** from the HTTPS address you use on your phone. Copy the full **LinkedIn redirect URL** shown there into **Auth → OAuth 2.0 settings → Authorized redirect URLs for your app** in your LinkedIn app. The address must be reachable by your browser after sign-in. A private Tailscale address works for a browser that can reach it. LinkedIn redirects the browser.
3. Store the LinkedIn Client Secret under **Paperclip → Secrets** in the company that will publish. In the plugin's company configuration, select that secret and enter your **LinkedIn Client ID**, the same **LinkedIn redirect URL**, and your **Authorized Paperclip user ID**. The **Show my Paperclip user ID** button displays the latter.
4. Return to **Company settings → Paperclip Social** on the same HTTPS address and choose **Connect LinkedIn**. Authorize your own app from the personal profile that should publish. Paperclip exchanges the code directly with LinkedIn and displays the linked profile and expiry date.

Paperclip keeps OAuth tokens encrypted in company-scoped plugin storage. The encryption key is derived from the app secret in Paperclip Secrets and is scoped to the publisher and app. If LinkedIn issues a programmatic refresh token and expiry, the plugin renews the access token on demand and verifies that the renewed token belongs to the same personal profile. The settings page displays the date after which a new browser connection will be needed. Apps without programmatic refresh must reconnect after access-token expiration. Reconnect also after replacing the app's client secret or revoking access on LinkedIn.

### Publish

Agents listed under **Authorized publishing agents** publish their assigned, checked-out publication task with the `publish-task-post` tool: the final post text comes from a task document and the image from a task attachment. To review and publish a task yourself, open the task's **LinkedIn** tab. There is no free-form composer.

Redirect URLs registered earlier as `/<company>/social` keep working: that route completes the LinkedIn sign-in and otherwise forwards to the settings page. Connect LinkedIn can be started from the settings page as long as it is opened on the redirect URL's origin.

### Use the local sign-in helper

The local helper remains available for manual token setup on a computer.

1. In your LinkedIn app, open **Auth → OAuth 2.0 settings → Authorized redirect URLs for your app**. Add and save `http://localhost:18768/login` exactly as written. LinkedIn documents this loopback setup in its [OAuth sample](https://learn.microsoft.com/en-us/linkedin/shared/authentication/sample-applications).
2. From the repository directory on your computer, run `npm run linkedin:token`. Open the URL it prints in a browser on the same computer. The helper is available only through the loopback interface and expires after ten minutes.
3. Enter your **Client ID** and **Client Secret** on that local page, then choose **Continue to LinkedIn**. Sign in with the personal profile you want to use and approve the three scopes. The local helper exchanges the callback code directly with LinkedIn and displays the access token once.
4. Save the displayed token in Paperclip Secrets and close the helper tab. The helper keeps credentials in memory during the flow and exits after serving the result.

In the plugin configuration, enter your **Authorized Paperclip user ID** and select the token secret under **LinkedIn access token secret (manual setup)**. This option supports installations with an existing manually provisioned token. A successful browser connection takes precedence.

Draft composition is session-local. The plugin stores revision fingerprints and publication state, so an identical approved revision for the same company, publisher, and LinkedIn profile is submitted at most once after a confirmed or uncertain result. If the API does not confirm the result, check the LinkedIn profile before trying a new revision. The publishing action requires the configured human; agent calls are rejected. Any change to post text, image, alt text, or LinkedIn identity requires a fresh review.

### Publish from a task

#### Agent publishing

Enter the delegated agents under **Authorized publishing agents** in the company plugin configuration. In Paperclip **Connectors**, enable **Paperclip Social** for those same agents and allow **Publish task post to LinkedIn**. The plugin uses the profile already connected by the configured publisher.

The agent checks out its assigned publication task, writes a dedicated task document containing only the public text, and attaches a PNG or JPEG to that task. It invokes `srahmel.paperclip-social:publish-task-post` with `issueId`, `documentKey`, `attachmentId`, and `altText`. The worker reads those task assets directly. Agent publishing requires an image by default. Turn off **Require an image for agent publications** to permit text-only agent posts. The task tab retains the public link and the tool returns it to the agent. Use a separate document key for each distinct post. Retries for a published document return the original link. An uncertain submission is held for verification.

### Manage a published post

The configured publisher can edit the text or confirm deletion of the recorded post from the LinkedIn task tab or its standalone publication confirmation. Paperclip uses the existing LinkedIn post ID. For older task publications, open the original on LinkedIn to read its text before entering a replacement. LinkedIn's text edit does not add or replace media. Publish a separately authorized replacement with the chosen task image when a post needs different media.

#### Manual publishing

Add the final post text to a task document and attach an optional PNG or JPEG to the same task. Open the task's **LinkedIn** tab, select the document and image, then review the public post. You can edit the text in the composer before review. **Approve and publish on LinkedIn** sends the reviewed version, and the task tab retains the LinkedIn link after publication. If the source document or attachment changes, review the updated version before publishing.

The standalone composer remains available in **Paperclip Social**. The plugin does not read feeds, send messages, or publish on a schedule.

LinkedIn references: [Share on LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin), [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), [Images API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api).
