# OAuth Setup Guide

This guide explains how to set up OAuth integration for all supported social media platforms.

## Overview

The OAuth implementation includes:

- **Stateless token exchange** with CSRF protection via state tokens
- **Encrypted credential storage** in Supabase (AES-256-GCM encryption)
- **Automatic token refresh** for platforms that support it
- **User-friendly error handling** per platform
- **Audit logging** of all OAuth connections
- **Rate limiting** on callback endpoints (built-in to Next.js)

## Architecture

### Flow

1. **Authorize Endpoint** (`/api/oauth/authorize?platform=instagram`)
   - Generates random state token (CSRF protection)
   - Stores state in `oauth_states` table (10-minute expiry)
   - Returns authorization URL for client to redirect to

2. **Callback Endpoint** (`/api/oauth/[platform]/callback`)
   - Receives code + state from OAuth provider
   - Verifies state token (prevents replay/CSRF attacks)
   - Exchanges code for access token
   - Fetches user profile from platform
   - Encrypts and stores credentials in Supabase
   - Logs connection event

3. **Token Refresh** (automatic)
   - Credentials are refreshed automatically when expired
   - `refreshCredentialsIfNeeded()` called before API access
   - Stale tokens returned if refresh fails (graceful degradation)

## Environment Setup

### 1. Generate Secret Key

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Copy the output to `.env.local`:

```env
SECRET_KEY=your_generated_hex_key_here
APP_URL=http://localhost:3001
```

### 2. Configure Supabase Tables

Run the migration:

```bash
psql postgresql://user:password@localhost:5432/postgres -f migrations/social_media_oauth_schema.sql
```

Or use the Supabase SQL editor to run `migrations/social_media_oauth_schema.sql`.

## Platform Configuration

### Instagram

**Required Scopes:**
- `instagram_business_basic` — Read basic profile info
- `instagram_business_content_publish` — Publish content

**Setup:**
1. Go to [Meta for Developers](https://developers.facebook.com/)
2. Create an app → Select "Consumer"
3. Add "Instagram Graph API" product
4. Get Client ID and Secret
5. Add redirect URI: `http://localhost:3001/api/oauth/instagram/callback`

```env
INSTAGRAM_CLIENT_ID=your_client_id
INSTAGRAM_CLIENT_SECRET=your_client_secret
```

### TikTok

**Required Scopes:**
- `video.upload` — Upload videos
- `user.info.basic` — Read basic profile info

**Setup:**
1. Go to [TikTok Developers](https://developers.tiktok.com/)
2. Create an app
3. Get Client ID and Secret
4. Redirect URI: `http://localhost:3001/api/oauth/tiktok/callback`

```env
TIKTOK_CLIENT_ID=your_client_id
TIKTOK_CLIENT_SECRET=your_client_secret
```

### YouTube

**Required Scopes:**
- `https://www.googleapis.com/auth/youtube.upload` — Upload videos
- `https://www.googleapis.com/auth/youtube.readonly` — Read the channel name

The connect screen asks for offline access so Google returns a refresh token. A Short is a normal upload: the app adds `#Shorts` to the title. YouTube only shelves it as a Short when the file is vertical and at most 3 minutes. YouTube cannot fetch a video from a URL, so the app downloads the public file and does a resumable upload.

**Setup:**
1. Go to [Google Cloud Console](https://console.cloud.google.com/)
2. Create a project
3. Enable YouTube Data API v3
4. Create OAuth 2.0 credentials (Web application)
5. Add redirect URI: `http://localhost:3001/api/oauth/youtube/callback`

```env
YOUTUBE_CLIENT_ID=your_client_id.apps.googleusercontent.com
YOUTUBE_CLIENT_SECRET=your_client_secret
```

### Facebook / Meta

**Required Scopes:**
- `pages_manage_metadata` — Manage page info
- `pages_read_engagement` — Read page analytics
- `pages_manage_posts` — Create/edit posts

**Setup:**
1. Go to [Meta for Developers](https://developers.facebook.com/)
2. Create an app → Select "Business"
3. Add "Facebook Login" product
4. Get App ID and Secret
5. Add redirect URI: `http://localhost:3001/api/oauth/facebook/callback`

```env
FACEBOOK_APP_ID=your_app_id
FACEBOOK_APP_SECRET=your_app_secret
```

### Twitter / X

**Required Scopes:**
- `tweet.read`, `tweet.write` — Read and post
- `users.read` — Read the account name
- `media.write` — Upload video and images (OAuth 2.0 user token; the v1.1 media endpoint is not used)
- `offline.access` — Refresh token

The connect flow uses OAuth 2.0 with PKCE. `SECRET_KEY` (already used to encrypt stored tokens) derives the PKCE verifier. Reconnect any account that was connected before `media.write` was requested.

**Setup:**
1. Go to the [X Developer Portal](https://developer.x.com/)
2. Create an app with User authentication settings (OAuth 2.0)
3. Type of app: Web App, confidential client
4. Set the callback URI: `http://localhost:3001/api/oauth/twitter/callback`
5. Turn on the scopes above

```env
TWITTER_CLIENT_ID=your_client_id
TWITTER_CLIENT_SECRET=your_client_secret
```

### LinkedIn

**Required Scopes:**
- `openid` and `profile` — Member id (OpenID userinfo; `/v2/me` is retired)
- `w_member_social` — Post on the member's personal feed

This posts as the person who connects. It does not post as a Company Page (`w_organization_social` is a separate product). Reconnect so the member id can be stored.

**Setup:**
1. Go to [LinkedIn Developers](https://www.linkedin.com/developers/)
2. Create an app
3. Get Client ID and Secret
4. Authorized redirect URLs: `http://localhost:3001/api/oauth/linkedin/callback`

```env
LINKEDIN_CLIENT_ID=your_client_id
LINKEDIN_CLIENT_SECRET=your_client_secret
```

### Snapchat

Snapchat has no API for posting to a personal account. The Marketing API (`adsapi.snapchat.com`) creates ads, and this app does not use it to pretend a Spotlight was posted.

Spotlight posting uses Snap's **Public Profile API** (`businessapi.snapchat.com`), which Snap gives to approved partners. A post is a Spotlight on a Public Profile: the video is encrypted (AES-256-CBC), uploaded, then submitted. Snap reviews it and can reject it. The video must be 5–300 seconds. The description is at most 160 characters.

**Required Scopes:**
- `snapchat-marketing-api` — Business login. Public Profile access is granted by Snap on top of this, not by adding another scope here.

**Setup:**
1. Apply for the [Public Profile API](https://developers.snap.com/marketing-api/Public-Profile-API/Introduction) and get a client id and secret
2. Redirect URI: `http://localhost:3001/api/oauth/snapchat/callback`
3. Set `SNAPCHAT_PUBLIC_PROFILE_ID` to the Public Profile UUID Spotlight should use

Until Snap approves the app, Connect can succeed and posting returns Snap's error. That is expected.

```env
SNAPCHAT_CLIENT_ID=your_client_id
SNAPCHAT_CLIENT_SECRET=your_client_secret
SNAPCHAT_PUBLIC_PROFILE_ID=public_profile_uuid
```

### Pinterest

**Required Scopes:**
- `boards:read` — List boards so a Pin can use a real board id
- `pins:read` — Read pins
- `pins:write` — Create pins
- `user_accounts:read` — Read the account name

**Setup:**
1. Go to [Pinterest Developers](https://developers.pinterest.com/)
2. Create an app
3. Get App ID and App Secret
4. Redirect URI: `http://localhost:3001/api/oauth/pinterest/callback`

```env
PINTEREST_CLIENT_ID=your_client_id
PINTEREST_CLIENT_SECRET=your_client_secret
PINTEREST_BOARD_ID=optional_numeric_board_id
```

Token exchange uses HTTP Basic auth (`client_id:client_secret`). A video Pin needs a real board id: set `PINTEREST_BOARD_ID` or pick a board on the Social page (Load my boards). The app registers the upload at `POST /v5/media`, uploads the file, waits until it succeeds, and creates the Pin. The cover is the first frame unless you pass a public cover image.

### Threads

Meta's Threads API. Same shape as Instagram: create a container, wait until it is ready, then publish. Text (500 characters), a public image, or a public video.

**Required Scopes:**
- `threads_basic`
- `threads_content_publish`

**Setup:**
1. Go to [Meta for Developers](https://developers.facebook.com/) and create an app, or open the existing one
2. Add the **Threads** use case and request `threads_basic` and `threads_content_publish`
3. Copy the Threads App ID and Threads App Secret (these are not the Facebook App ID and secret)
4. Add the redirect URI: `http://localhost:3001/api/oauth/threads/callback`
5. Until the app is reviewed, only Threads testers can grant access

The short-lived token is exchanged for a 60-day token on connect and refreshed with `th_refresh_token`.

```env
THREADS_APP_ID=your_threads_app_id
THREADS_APP_SECRET=your_threads_app_secret
```

Run `migrations/2026_threads_platform.sql` on the database that stores social credentials so a Threads row is allowed.

## Posting

`/social` connects accounts and posts. Preview is the default. A live post sends `confirm: "PUBLISH_LIVE"`. Instagram and the Facebook Page still use `IG_ACCESS_TOKEN`, `FB_ACCESS_TOKEN` and `FB_PAGE_ID`. Every other platform posts with the account connected on `/social`.

| Platform | What a live post does | Extra env |
| --- | --- | --- |
| YouTube | Resumable upload of a public video as a public video with `#Shorts` | `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` |
| X | OAuth 2.0 chunked media upload, then a post | `TWITTER_CLIENT_ID`, `TWITTER_CLIENT_SECRET`, `SECRET_KEY` |
| Pinterest | Video Pin on a board | `PINTEREST_CLIENT_ID`, `PINTEREST_CLIENT_SECRET`, optional `PINTEREST_BOARD_ID` |
| LinkedIn | Personal feed video | `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET` |
| Snapchat | Spotlight on a Public Profile, partner API only | `SNAPCHAT_CLIENT_ID`, `SNAPCHAT_CLIENT_SECRET`, `SNAPCHAT_PUBLIC_PROFILE_ID` |
| Threads | Text, image, or video | `THREADS_APP_ID`, `THREADS_APP_SECRET` |

Videos that have to be uploaded from this server (YouTube, X, Pinterest, LinkedIn, Snapchat) are capped at 128 MB. Threads and Instagram/Facebook fetch the public https address themselves.

If a platform's client id and secret are missing, `/social` shows **Not configured** and names the env vars. It does not treat that as a failed post.

## API Usage

### 1. Get Authorization URL

```javascript
const response = await fetch('/api/oauth/authorize?platform=instagram', {
  headers: {
    'Authorization': `Bearer ${userSessionToken}`
  }
});

const { authUrl, state } = await response.json();

// Redirect user to authUrl
window.location.href = authUrl;
```

### 2. Handle OAuth Callback

The callback is handled automatically by the API. The browser receives:

```json
{
  "ok": true,
  "platform": "instagram",
  "accountIdentifier": "my_business_account",
  "message": "Successfully connected to Instagram"
}
```

### 3. Retrieve Stored Credentials

```javascript
import { getSocialMediaCredentials } from '@/lib/supabaseCredentials';

const credentials = await getSocialMediaCredentials(
  env,
  userId,
  'instagram'
);

// Returns:
// {
//   accessToken: "...",
//   refreshToken: "...",
//   expiresAt: 1234567890,
//   accountIdentifier: "my_business_account"
// }
```

### 4. Refresh Credentials If Needed

```javascript
import { refreshCredentialsIfNeeded } from '@/lib/supabaseCredentials';

const credentials = await refreshCredentialsIfNeeded(
  env,
  userId,
  'instagram'
);

// Returns fresh credentials, or stale ones if refresh failed
```

### 5. List Connected Platforms

```javascript
import { listConnectedPlatforms } from '@/lib/supabaseCredentials';

const platforms = await listConnectedPlatforms(env, userId);

// Returns:
// [
//   {
//     platform: "instagram",
//     accountIdentifier: "my_business_account",
//     expiresAt: "2024-12-31T23:59:59Z",
//     scopes: ["instagram_business_basic", "instagram_business_content_publish"]
//   }
// ]
```

## Error Handling

### Common Errors

| Error | Cause | Solution |
|-------|-------|----------|
| `Invalid OAuth state` | CSRF token expired or invalid | User should restart OAuth flow |
| `Token exchange failed` | Platform rejected authorization code | Check CLIENT_ID and CLIENT_SECRET |
| `Authentication required` | Missing session token | User must be logged in |
| `Unsupported platform` | Platform not in OAUTH_CONFIGS | Add platform configuration |

### Platform-Specific Errors

**Instagram:**
- `Invalid platform token` → Regenerate token from Meta dashboard
- `User is not a business account` → Convert to business account

**TikTok:**
- `Access denied` → Check scopes in app settings
- `Invalid redirect_uri` → Verify exact match in platform settings

**YouTube:**
- `The user has not granted the application the necessary permissions` → User must complete OAuth flow
- `Quota exceeded` → Check API quotas in Google Console

**Twitter:**
- `Invalid client_id` → Verify credentials in Twitter portal
- `The redirect_uri does not match` → Check exact URI match

## Security Best Practices

### 1. Store SECRET_KEY Safely

- **Never** commit to git
- Use `.env.local` (in .gitignore)
- In production, use a secret manager (AWS Secrets Manager, Hashicorp Vault, etc.)

### 2. CSRF Protection

- State tokens are verified on callback
- Tokens expire after 10 minutes
- Invalid/expired states are rejected

### 3. Encryption

- Tokens encrypted with AES-256-GCM
- Unique salt and IV per encryption
- Authentication tag prevents tampering

### 4. Audit Logging

- All OAuth connections logged to `social_media_connections_log`
- Includes IP address and user agent
- Track suspicious connection patterns

### 5. Row-Level Security (RLS)

- Users can only access their own credentials
- Service role needed for admin operations
- Credentials never returned to client-side code

## Troubleshooting

### "Missing SECRET_KEY" Error

```bash
# Generate one:
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

# Add to .env.local:
SECRET_KEY=your_generated_key
```

### "Supabase not configured" Error

Ensure in `.env.local`:
```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your_service_role_key
SUPABASE_ANON_KEY=your_anon_key
```

### "Failed to resolve user ID" Error

- Check that Bearer token is valid
- Verify Supabase auth endpoint is accessible
- User session may have expired

### Platform-Specific Timeouts

Some platforms are slow to respond. Increase timeout in `[platform]/callback.js`:

```javascript
signal: AbortSignal.timeout(20_000) // 20 seconds
```

## Testing

### Test OAuth Flow Locally

```bash
# 1. Start dev server
npm run dev

# 2. In browser, navigate to:
# http://localhost:3001/auth/connect/instagram

# 3. Complete OAuth flow

# 4. Check Supabase: social_media_credentials table should have new record
```

### Test Token Encryption

```bash
node -e "
const tm = require('./lib/tokenManager.js');
const token = 'test_token_12345';
const encrypted = tm.encryptToken(token, 'your_secret_key');
const decrypted = tm.decryptToken(encrypted, 'your_secret_key');
console.log('Original:', token);
console.log('Decrypted:', decrypted);
console.log('Match:', token === decrypted);
"
```

## Production Checklist

- [ ] All platform credentials added to secrets manager
- [ ] SECRET_KEY generated and stored securely
- [ ] Supabase RLS policies enabled
- [ ] Audit logging enabled
- [ ] Rate limiting configured
- [ ] Redirect URIs set correctly for each platform
- [ ] HTTPS enforced in production
- [ ] CORS headers configured
- [ ] Error logging configured (Sentry, etc.)
- [ ] Scheduled cleanup job for expired states
