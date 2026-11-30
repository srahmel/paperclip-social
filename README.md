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

1. In the LinkedIn Developer Portal, enable **Share on LinkedIn** and **Sign In with LinkedIn using OpenID Connect** on your own app. Obtain a member OAuth access token with `w_member_social`, `openid`, and `profile`. You can generate the token in the developer portal where available, or use your app’s [LinkedIn OAuth authorization flow](https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow).
2. Add the token directly to **Paperclip Secrets** for the company that will publish. The plugin resolves the reference at call time. Replace the secret when the token expires or is revoked. This version uses a manually provisioned token.
3. Open **Paperclip Social → Publisher setup** to see your Paperclip user ID. In the plugin’s company configuration, set **Authorized Paperclip user ID** and select the token under **LinkedIn access token secret**. The API version defaults to `202608`. Set a supported version when LinkedIn retires it.
4. Paste a draft in **Paperclip Social**, add a PNG or JPEG up to 5 MiB and alt text if needed, then choose **Review LinkedIn post**. Check the destination profile and exact preview. **Approve and publish on LinkedIn** sends the public post. Paperclip displays the link when LinkedIn confirms it.

Draft composition is session-local. The plugin stores revision fingerprints and publication state, so an identical approved revision for the same company, publisher, and LinkedIn profile is submitted at most once after a confirmed or uncertain result. If the API does not confirm the result, check the LinkedIn profile before trying a new revision. The publishing action requires the configured human; agent calls are rejected. Any change to post text, image, alt text, or LinkedIn identity requires a fresh review.

The screen supports the personal-profile publishing step. Copy a draft or download its image from the relevant Paperclip task before opening the composer. The plugin does not read feeds, send messages, or publish on a schedule.

LinkedIn references: [Share on LinkedIn](https://learn.microsoft.com/en-us/linkedin/consumer/integrations/self-serve/share-on-linkedin), [Posts API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api), [Images API](https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/images-api).
