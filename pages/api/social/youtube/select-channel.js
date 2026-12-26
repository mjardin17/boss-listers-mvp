// POST /api/social/youtube/select-channel  body: { channelId }
// Finalize a pending YouTube channel selection: bind the stored token to the
// chosen channel (its own vault slot: refresh token, name, thumbnail,
// subscriber count). GET lists the pending channels to pick from.
// Server-side only: tokens never leave this file and are never returned.
const { requireSession } = require('../../../lib/requireSession');
const tokenManager = require('../../../../lib/tokenManager');
const supabaseCredentials = require('../../../../lib/supabaseCredentials');
const { rest } = require('../../../../lib/supabaseRest');

function envFor() {
  return {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
    SECRET_KEY: process.env.SECRET_KEY,
  };
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const session = await requireSession(req, res);
  if (!session) return;

  const env = envFor();
  const userId = session.userId;

  if (req.method === 'GET') {
    // List the pending YouTube channel selection (safe metadata only).
    try {
      const creds = await tokenManager.getCredentials(env, userId, 'youtube', { channelId: null });
      if (!creds || !creds.additionalData?.pendingChannelSelection) {
        return res.status(200).json({ ok: true, channels: [], pending: false });
      }
      const channels = Array.isArray(creds.additionalData.channels) ? creds.additionalData.channels : [];
      return res.status(200).json({ ok: true, channels, pending: true });
    } catch (err) {
      return res.status(500).json({ ok: false, error: 'Could not read pending YouTube channels.' });
    }
  }

  // POST: bind the pending token to the chosen channel.
  const { channelId } = req.body || {};
  if (!channelId || typeof channelId !== 'string') {
    return res.status(400).json({ ok: false, error: 'Choose a channel first.' });
  }

  try {
    const creds = await tokenManager.getCredentials(env, userId, 'youtube', { channelId: null });
    if (!creds || !creds.additionalData?.pendingChannelSelection) {
      return res.status(400).json({ ok: false, error: 'No pending YouTube channel selection. Connect YouTube first.' });
    }
    const channels = Array.isArray(creds.additionalData.channels) ? creds.additionalData.channels : [];
    const chosen = channels.find((c) => String(c.channelId) === String(channelId));
    if (!chosen) {
      return res.status(400).json({ ok: false, error: 'That channel is not in your selection. Pick one from the list.' });
    }

    // Finalize the pending row as this channel's own vault slot.
    await supabaseCredentials.storeSocialMediaCredentials(
      env,
      userId,
      'youtube',
      {
        accessToken: creds.accessToken,
        refreshToken: creds.refreshToken || null,
        expiresAt: creds.expiresAt || null,
        expiresIn: creds.expiresIn || null,
        scopes: creds.scopes || [],
        accountIdentifier: chosen.channelTitle,
        additionalData: { selectedChannel: true },
      },
      {
        channelId: chosen.channelId,
        channelTitle: chosen.channelTitle,
        channelThumbnailUrl: chosen.channelThumbnailUrl,
        channelSubscriberCount: chosen.channelSubscriberCount,
      },
    );

    return res.status(200).json({
      ok: true,
      platform: 'youtube',
      channel: {
        channelId: chosen.channelId,
        channelTitle: chosen.channelTitle,
        channelThumbnailUrl: chosen.channelThumbnailUrl,
        channelSubscriberCount: chosen.channelSubscriberCount,
      },
      message: `Connected YouTube channel "${chosen.channelTitle}".`,
    });
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message || 'Could not select the YouTube channel.' });
  }
}
