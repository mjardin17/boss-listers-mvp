"use strict";
// lib/keywordFunnel/rules.js
// What each platform actually allows for the keyword funnel, with the rule
// cited and its URL. Joshua's own accounts only; nothing here invents
// permissions. Sources checked 2026-12-23.

const STORE_URL_RULE = "https://jardinsoutpost.pages.dev";

const RULES = {
  instagram: {
    label: "Instagram",
    publicReply: {
      allowed: true,
      condition: "IG_ACCESS_TOKEN saved and the app holds the Instagram comments permission (instagram_business_manage_comments with Instagram Login). For Joshua's own account Standard Access is enough — App Review is only needed to serve accounts he does not own or manage.",
      rule: "The pages/permissions reference lists 'Publish a comment on a Page post' style comment management as the allowed usage of the comments permission; Instagram comment replies run through the Instagram API with Instagram Login.",
      sourceUrl: "https://developers.facebook.com/docs/permissions",
    },
    privateReply: {
      allowed: "conditional",
      condition: "Only with the messaging permission (instagram_business_manage_messages) granted and message access enabled on the account. Then exactly ONE private reply per comment is allowed, within 7 days of the comment. Without that permission: public reply only.",
      rule: "'Only one message can be sent to the Instagram user who commented' — private replies must go out within 7 days of the comment (during the broadcast for Live comments). Follow-ups are allowed only after the person responds, inside the 24-hour standard messaging window.",
      sourceUrl: "https://developers.facebook.com/docs/instagram-platform/instagram-api-with-instagram-login/messaging",
    },
    dmOutsideWindow: {
      allowed: false,
      condition: "Automated DMs outside the rules above are not allowed. The standard messaging window is 24 hours from the person's last message; a comment alone opens the one private reply, nothing more.",
      rule: "'Businesses have the duration of the standard messaging window to respond to a user... For most user actions, it lasts 24 hours.' Sending outside it fails with error 10, subcode 2534022.",
      sourceUrl: "https://developers.facebook.com/documentation/business-messaging/messenger-platform/policy",
    },
    appReviewNeeded: "Only if the app ever serves Instagram accounts Joshua does not own or manage (Advanced Access + App Review). For his own account: no App Review, but the messaging permission and webhook setup are still required before any DM feature works.",
  },
  facebook: {
    label: "Facebook Page",
    publicReply: {
      allowed: true,
      condition: "FB_ACCESS_TOKEN (Page token) saved and the app holds pages_manage_engagement. For Joshua's own Page Standard Access is enough.",
      rule: "The permissions reference lists 'Publish a comment on a Page post' as the allowed usage of pages_manage_engagement.",
      sourceUrl: "https://developers.facebook.com/docs/permissions",
    },
    privateReply: {
      allowed: "conditional",
      condition: "Only with pages_messaging granted. Exactly ONE private message per person who commented, within 7 days of the comment. Follow-ups only after they respond, inside the 24-hour window.",
      rule: "'Only one message can be sent to the person who commented. The message must be sent within 7 days from when the post or comment was created.' (Messenger Platform Private Replies.)",
      sourceUrl: "https://developers.facebook.com/documentation/business-messaging/messenger-platform/discovery/private-replies",
    },
    dmOutsideWindow: {
      allowed: false,
      condition: "Bulk or broadcast DMs are not allowed; conversations must be user-initiated except the one private reply.",
      rule: "'To send messages to a person on Messenger or Instagram, the conversation must be initiated by that person' — except the documented Private Replies exception.",
      sourceUrl: "https://developers.facebook.com/documentation/business-messaging/messenger-platform/send-messages",
    },
    appReviewNeeded: "Advanced Access + App Review only if the app serves Pages Joshua does not own or manage. For his own Page: no App Review; the Page token needs the MESSAGING task on the Page before private replies work.",
  },
  tiktok: {
    label: "TikTok",
    publicReply: {
      allowed: "not-wired",
      condition: "No automated public reply from BossListers today: the TikTok developer platform (Content Posting API) has no comment surface, and the repo has no TikTok comment code. Joshua replies by hand in the TikTok app. TikTok's Business Messaging API keyword auto-replies fire inside an inbox thread, never from a comment.",
      rule: "TikTok's developer platform ships no webhook for organic comments ('there is no webhook for comments, DMs, mentions, follows, or likes' on developers.tiktok.com surfaces); the Business Messaging API cannot start a conversation from a comment.",
      sourceUrl: "https://developers.tiktok.com/doc/content-posting-api-get-started",
    },
    privateReply: {
      allowed: false,
      condition: "No comment-to-DM exists on TikTok. A comment cannot open a messaging window; the Business Messaging API is reply-only (the viewer must message first). DM APIs are also unavailable to accounts registered in the EEA/UK/Switzerland.",
      rule: "TikTok Community Guidelines prohibit fake engagement and unauthorized automation acting on the platform; tooling that drives the account by unofficial means risks the account.",
      sourceUrl: "https://www.tiktok.com/community-guidelines",
    },
    dmOutsideWindow: {
      allowed: false,
      condition: "Same as above — no API path at all for this funnel on TikTok.",
      rule: "See TikTok Community Guidelines (fake engagement / unauthorized automation) and TikTok Business Messaging API documentation (reply-only).",
      sourceUrl: "https://www.tiktok.com/community-guidelines",
    },
    appReviewNeeded: "TikTok app verification would be needed before any TikTok surface could be wired; none is wired, so nothing to review today.",
  },
};

function reportPerPlatform() {
  return Object.entries(RULES).map(([platform, r]) => ({
    platform,
    label: r.label,
    publicReply: r.publicReply,
    privateReply: r.privateReply,
    dmOutsideWindow: r.dmOutsideWindow,
    appReviewNeeded: r.appReviewNeeded,
    summary:
      platform === "instagram"
        ? "Public reply: allowed. One private reply per comment (7-day window): only with the messaging permission. Otherwise public reply only."
        : platform === "facebook"
          ? "Public reply: allowed. One private reply per commenter (7-day window): only with pages_messaging. Otherwise public reply only."
          : "No automated replies: no comment API on the developer platform and no comment-to-DM. Joshua replies by hand.",
  }));
}

module.exports = { RULES, reportPerPlatform, STORE_URL_RULE };
