# Paperclip Social

A self-hosted Paperclip plugin for publishing to a personal LinkedIn profile. It posts reviewed text and an optional PNG or JPEG directly through LinkedIn. The browser and Paperclip host exchange the draft for review. Outbound publishing requests go directly to LinkedIn's API and image upload endpoint.

## Build and install

```sh
npm ci
npm run typecheck
npm test
```

Install the built repository directory in Paperclip’s Plugin Manager using its absolute path on the Paperclip server. The build includes the worker, manifest, and plugin page. Installation and account authorization are separate steps.

## Connect a personal LinkedIn profile

### Get the token from LinkedIn

Open [LinkedIn My Apps](https://www.linkedin.com/developers/apps) and select or create your own developer app. On its **Products** tab, enable **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect**. The requested scopes are `w_member_social` for posting and `openid` and `profile` for checking your personal profile before publishing.

If the [LinkedIn Token Generator](https://www.linkedin.com/developers/tools/oauth/token-generator) is visible in your signed-in Developer Portal, select your app, choose **3-legged OAuth**, and select those three scopes. Authorize with the personal LinkedIn profile that should publish and copy the **Access Token** from the token details. The generator is an optional shortcut.

If the generator does not display a form, follow LinkedIn’s [authorization code flow](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow) directly:

1. Register an HTTPS callback you control under **Auth → Authorized redirect URLs for your app**. Paperclip Social expects an existing token and does not provide an OAuth callback.
2. Send your browser to LinkedIn’s authorization endpoint with your app’s client ID, registered callback, the three scopes, and a random state value. Sign in with the personal profile that should publish and approve the request.
3. Check the returned state in your callback. Exchange the returned authorization code for an access token from your own server using the client secret and the same callback URL. The LinkedIn response contains `access_token` and `expires_in`. Keep the client secret and the access token out of Git and logs.

### Select it in Paperclip

1. In the Paperclip company that will publish, save the token in **Secrets**, for example as `LinkedIn publishing token`.
2. Open **Paperclip Social → Publisher setup → Show my Paperclip user ID**. In the plugin’s company configuration, enter that ID in **Authorized Paperclip user ID**. Select the saved secret under **LinkedIn access token secret**. Leave the API version at its default unless LinkedIn requires a different supported version.
3. Paste a draft in **Paperclip Social**, add a PNG or JPEG up to 5 MiB and alt text if needed, then choose **Review LinkedIn post**. Check the destination profile and exact preview. **Approve and publish on LinkedIn** sends the public post. Paperclip displays the link when LinkedIn confirms it.

The plugin reads the token through the company secret. When the token expires or is revoked, generate a new access token and replace the value of the same secret. Keep the secret binding on the latest version to use the replacement automatically.

Draft composition is session-local. The plugin stores revision fingerprints and publication state, so an identical approved revision for the same company, publisher, and LinkedIn profile is submitted at most once after a confirmed or uncertain result. If the API does not confirm the result, check the LinkedIn profile before trying a new revision. The publishing action requires the configured human; agent calls are rejected. Any change to post text, image, alt text, or LinkedIn identity requires a fresh review.

The screen supports the personal-profile publishing step. Copy a draft or download its image from the relevant Paperclip task before opening the composer. The plugin does not read feeds, send messages, or publish on a schedule.

LinkedIn references: [Share on LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin), [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), [Images API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api).
