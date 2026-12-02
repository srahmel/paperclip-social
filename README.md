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

### Use the local sign-in helper

1. In your LinkedIn app, open **Auth → OAuth 2.0 settings → Authorized redirect URLs for your app**. Add and save `http://localhost:18768/login` exactly as written. LinkedIn documents this loopback setup in its [OAuth sample](https://learn.microsoft.com/en-us/linkedin/shared/authentication/sample-applications).
2. From the repository directory on your computer, run `npm run linkedin:token`. Open the URL it prints in a browser on the same computer. The helper is available only through the loopback interface and expires after ten minutes.
3. Enter your **Client ID** and **Client Secret** on that local page, then choose **Continue to LinkedIn**. Sign in with the personal profile you want to use and approve the three scopes. The local helper exchanges the callback code directly with LinkedIn and displays the access token once.
4. Save the displayed token in Paperclip Secrets and close the helper tab. The helper keeps credentials in memory during the flow and exits after serving the result.

### Select it in Paperclip

1. In the Paperclip company that will publish, save the token in **Secrets**, for example as `LinkedIn publishing token`.
2. Open **Paperclip Social → Publisher setup → Show my Paperclip user ID**. In the plugin’s company configuration, enter that ID in **Authorized Paperclip user ID**. Select the saved secret under **LinkedIn access token secret**. Leave the API version at its default unless LinkedIn requires a different supported version.
3. Paste a draft in **Paperclip Social**, add a PNG or JPEG up to 5 MiB and alt text if needed, then choose **Review LinkedIn post**. Check the destination profile and exact preview. **Approve and publish on LinkedIn** sends the public post. Paperclip displays the link when LinkedIn confirms it.

The plugin reads the token through the company secret. When the token expires or is revoked, generate a new access token and replace the value of the same secret. Keep the secret binding on the latest version to use the replacement automatically.

Draft composition is session-local. The plugin stores revision fingerprints and publication state, so an identical approved revision for the same company, publisher, and LinkedIn profile is submitted at most once after a confirmed or uncertain result. If the API does not confirm the result, check the LinkedIn profile before trying a new revision. The publishing action requires the configured human; agent calls are rejected. Any change to post text, image, alt text, or LinkedIn identity requires a fresh review.

The screen supports the personal-profile publishing step. Copy a draft or download its image from the relevant Paperclip task before opening the composer. The plugin does not read feeds, send messages, or publish on a schedule.

LinkedIn references: [Share on LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin), [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), [Images API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api).
