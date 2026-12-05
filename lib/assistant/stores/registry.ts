// lib/assistant/stores/registry.ts
// Every store the owner sells on, and what each one can really do.
//
// Each line here was checked against the store's own official API reference.
// Nothing is claimed that the API does not do:
//
//   eBay              Commerce Message API — reads and sends conversations
//   Facebook Page     Graph API Conversations API (messenger) — reads and sends
//   Instagram DMs     Instagram Messaging API — reads and sends
//   TikTok Shop       Customer Service API — reads and sends (scope needs approval)
//   Bonanza           Bonapitit getMessagesList/getMessages/createMessage
//   Whatnot           Seller API v2 — no buyer-message endpoint at all
//   Etsy              Open API v3 (77 paths) — no messages, conversations or offers
//   Mercari           no public seller API; only approved partners
//   Poshmark          no public developer API, SDK or portal
//   Depop             Seller API is partner-only and has no messages endpoint
//   Facebook Market   no message API — Marketplace is buyer to buyer
//   Amazon            SP-API Messaging v1 is send-only; no read operation
//   Shopify           no conversation endpoint in the Admin API
//   Storefront site   the site's own contact email
//   Email             the mailbox itself
//
// A store with no message API is tracked from the notification email the
// store sends the owner. That is real data too — the email is the only
// channel those stores give us.

import type { StoreId, StoreStatus } from "../types";

export type EmailRule = {
  /** Matches the From address. */
  from?: RegExp[];
  /** Matches the Subject line. */
  subject?: RegExp[];
  /** Matches the message body. */
  body?: RegExp[];
};

export type StoreDefinition = {
  id: StoreId;
  label: string;
  /** Where buyer messages come from. */
  messageSource: "api" | "email" | "none";
  /** How a reply gets back to the buyer. */
  sendMode: "api" | "manual";
  /** The official API used, when there is one. */
  apiName: string | null;
  /** The scopes or permissions the owner has to grant. */
  scopes: string[];
  /** What the owner has to do to connect it. */
  connectSteps: string[];
  /** Where the owner opens the chat by hand. */
  inboxUrl: string | null;
  /** The notification email the store sends. */
  emailRules: EmailRule[];
  /** A note shown on the store panel. */
  note: string;
};

export const STORES: StoreDefinition[] = [
  {
    id: "ebay",
    label: "eBay",
    messageSource: "api",
    sendMode: "api",
    apiName: "Commerce Message API (commerce.message)",
    scopes: ["https://api.ebay.com/oauth/api_scope/commerce.message", "https://api.ebay.com/oauth/api_scope/sell.order"],
    connectSteps: [
      "Set EBAY_CLIENT_ID, EBAY_CLIENT_SECRET and EBAY_REFRESH_TOKEN in .env.local.",
      "The refresh token must carry the sell.order and commerce.message scopes.",
    ],
    inboxUrl: "https://www.ebay.com/messages/",
    emailRules: [
      { from: [/@ebay\.com$/i, /ebay@ebay\./i], subject: [/message/i, /question/i, /offer/i, /order/i, /refund/i, /return/i] },
    ],
    note: "Buyer chats, orders and stock are read straight from eBay.",
  },
  {
    id: "facebook_page",
    label: "Facebook Page",
    messageSource: "api",
    sendMode: "api",
    apiName: "Graph API Conversations API (messenger)",
    scopes: ["pages_read_engagement", "pages_messaging", "pages_manage_metadata"],
    connectSteps: [
      "Set FB_PAGE_ID and FB_ACCESS_TOKEN in .env.local.",
      "The token must be a Page token with pages_messaging and pages_read_engagement.",
    ],
    inboxUrl: "https://www.facebook.com/messages/",
    emailRules: [{ from: [/@facebookmail\.com$/i, /@facebook\.com$/i], subject: [/messenger/i, /message/i, /page/i] }],
    note: "Messenger conversations with your Page are read and can be answered.",
  },
  {
    id: "instagram",
    label: "Instagram DMs",
    messageSource: "api",
    sendMode: "api",
    apiName: "Instagram Messaging API",
    scopes: ["instagram_basic", "instagram_manage_messages", "pages_read_engagement"],
    connectSteps: [
      "Set IG_USER_ID and IG_ACCESS_TOKEN in .env.local.",
      "The professional account must be linked to a Page and the token must carry instagram_manage_messages.",
    ],
    inboxUrl: "https://www.instagram.com/direct/inbox/",
    emailRules: [{ from: [/@instagram\.com$/i, /@facebookmail\.com$/i], subject: [/instagram/i, /direct/i, /message/i] }],
    note: "DMs to your Instagram account are read and can be answered.",
  },
  {
    id: "tiktok_shop",
    label: "TikTok Shop",
    messageSource: "api",
    sendMode: "api",
    apiName: "Customer Service API (seller.customer_service)",
    scopes: ["seller.customer_service"],
    connectSteps: [
      "Set TIKTOK_SHOP_APP_KEY, TIKTOK_SHOP_APP_SECRET and the shop access token in .env.local.",
      "Ask TikTok for the seller.customer_service scope, then have the shop authorise your app.",
    ],
    inboxUrl: "https://seller-us.tiktok.com/creator-center/ IM/chat",
    emailRules: [{ from: [/@tiktok\.com$/i, /@tiktokshop\.com$/i], subject: [/tiktok/i, /order/i, /refund/i, /message/i] }],
    note: "Shop buyer chats, once the customer-service scope is approved.",
  },
  {
    id: "whatnot",
    label: "Whatnot",
    messageSource: "email",
    sendMode: "manual",
    apiName: null,
    scopes: [],
    connectSteps: [
      "Set WHATNOT_API_TOKEN in .env.local for orders and shipments.",
      "Turn on the Whatnot emails that tell you a buyer wrote, so they land in the mailbox.",
    ],
    inboxUrl: "https://www.whatnot.com/messages",
    emailRules: [{ from: [/@whatnot\.com$/i], subject: [/message/i, /chat/i, /order/i, /offer/i, /refund/i, /return/i] }],
    note: "Whatnot's Seller API has no buyer-message endpoint, so chats come from its emails.",
  },
  {
    id: "etsy",
    label: "Etsy",
    messageSource: "email",
    sendMode: "manual",
    apiName: null,
    scopes: [],
    connectSteps: [
      "Turn on the Etsy emails for new messages, offers and order updates.",
      "They are read from the mailbox and filed under Etsy.",
    ],
    inboxUrl: "https://www.etsy.com/your/purchases/messages",
    emailRules: [{ from: [/@etsy\.com$/i, /@mail\.etsy\.com$/i], subject: [/message/i, /offer/i, /order/i, /receipt/i, /review/i, /refund/i] }],
    note: "Etsy's Open API v3 has no messages, conversations or offers endpoint.",
  },
  {
    id: "mercari",
    label: "Mercari",
    messageSource: "email",
    sendMode: "manual",
    apiName: null,
    scopes: [],
    connectSteps: [
      "Turn on the Mercari emails for new messages and offers.",
      "They are read from the mailbox and filed under Mercari.",
    ],
    inboxUrl: "https://jp.mercari.com/messages/",
    emailRules: [{ from: [/@mercari\.com$/i], subject: [/message/i, /offer/i, /purchase/i, /ship/i] }],
    note: "Mercari has no official public seller API for buyers or chats.",
  },
  {
    id: "poshmark",
    label: "Poshmark",
    messageSource: "email",
    sendMode: "manual",
    apiName: null,
    scopes: [],
    connectSteps: [
      "Turn on the Poshmark emails for new messages, offers and sales.",
      "They are read from the mailbox and filed under Poshmark.",
    ],
    inboxUrl: "https://poshmark.com/messages",
    emailRules: [{ from: [/@poshmark\.com$/i], subject: [/message/i, /offer/i, /bundle/i, /sale/i, /order/i] }],
    note: "Poshmark has no official public seller API for buyers or chats.",
  },
  {
    id: "depop",
    label: "Depop",
    messageSource: "email",
    sendMode: "manual",
    apiName: null,
    scopes: [],
    connectSteps: [
      "Turn on the Depop emails for new messages, offers and sales.",
      "They are read from the mailbox and filed under Depop.",
    ],
    inboxUrl: "https://www.depop.com/messages",
    emailRules: [{ from: [/@depop\.com$/i], subject: [/message/i, /offer/i, /sale/i, /order/i, /shipping/i] }],
    note: "Depop has no official public seller API for buyers or chats.",
  },
  {
    id: "facebook_marketplace",
    label: "Facebook Marketplace",
    messageSource: "email",
    sendMode: "manual",
    apiName: null,
    scopes: [],
    connectSteps: [
      "Turn on the Facebook Marketplace emails about buyer messages.",
      "They are read from the mailbox and filed under Facebook Marketplace.",
    ],
    inboxUrl: "https://www.facebook.com/marketplace/inbox/",
    emailRules: [{ from: [/@facebookmail\.com$/i, /@facebook\.com$/i], subject: [/marketplace/i, /offer/i, /message/i] }],
    note: "Marketplace is buyer to buyer. Meta has no Marketplace message API.",
  },
  {
    id: "bonanza",
    label: "Bonanza",
    messageSource: "api",
    sendMode: "api",
    apiName: "Bonanza Bonapitit (getMessagesList, getMessages, createMessage)",
    scopes: [],
    connectSteps: [
      "Set BONANZA_DEV_ID, BONANZA_CERT_ID and BONANZA_ACCESS_TOKEN in .env.local.",
      "The access token is the seller's bonanzleAuthToken from fetchToken, after the seller approves your app.",
    ],
    inboxUrl: "https://www.bonanza.com/your_items/messages",
    emailRules: [{ from: [/@bonanza\.com$/i], subject: [/offer/i, /message/i, /sale/i, /order/i, /inquiry/i] }],
    note: "Buyer chats are read through the Bonanza API.",
  },
  {
    id: "amazon",
    label: "Amazon",
    messageSource: "email",
    sendMode: "manual",
    apiName: null,
    scopes: [],
    connectSteps: [
      "In Seller Central, turn on the buyer-message email under Notification Preferences.",
      "Amazon sends each buyer message to that address; it is read from the mailbox.",
    ],
    inboxUrl: "https://sellercentral.amazon.com/messaging",
    emailRules: [
      { from: [/@marketplace\.amazon\.com$/i, /@amazon\.com$/i], subject: [/message/i, /order/i, /return/i, /refund/i, /offer/i] },
    ],
    note: "Amazon's Selling Partner Messaging API is send-only. There is no read operation.",
  },
  {
    id: "shopify",
    label: "Shopify",
    messageSource: "email",
    sendMode: "manual",
    apiName: null,
    scopes: [],
    connectSteps: [
      "Turn on the Shopify Inbox emails for new customer conversations.",
      "They are read from the mailbox and filed under Shopify.",
    ],
    inboxUrl: "https://admin.shopify.com/store/",
    emailRules: [{ from: [/@shopify\.com$/i, /notifications@/i], subject: [/message/i, /inbox/i, /customer/i, /order/i, /contact/i] }],
    note: "Shopify Inbox conversations are not in the Admin API. There is no conversation scope.",
  },
  {
    id: "storefront",
    label: "Storefront site",
    messageSource: "email",
    sendMode: "manual",
    apiName: null,
    scopes: [],
    connectSteps: [
      "Make sure the site's contact form sends to the mailbox Boss Listers reads.",
    ],
    inboxUrl: "https://jardinsoutpost.com",
    emailRules: [
      {
        from: [/jardinsoutpost/i, /@jardinsoutpost\.com$/i, /@gmail\.com$/i],
        subject: [/contact/i, /enquiry/i, /question/i, /order/i, /message/i],
        body: [/jardinsoutpost/i, /contact form/i, /website order/i],
      },
    ],
    note: "The site has no inbox of its own. Its contact form writes to the mailbox.",
  },
  {
    id: "email",
    label: "Email",
    messageSource: "api",
    sendMode: "api",
    apiName: "IMAP (mailbox) and SMTP",
    scopes: [],
    connectSteps: [
      "Set MAIL_IMAP_HOST, MAIL_USERNAME and MAIL_PASSWORD (or the mail OAuth keys) in .env.local.",
      "Set MAIL_SMTP_HOST and MAIL_FROM for sending approved replies.",
    ],
    inboxUrl: null,
    emailRules: [],
    note: "The mailbox itself. It is also how every other store's notifications arrive.",
  },
];

export const STORE_BY_ID: Record<string, StoreDefinition> = Object.fromEntries(
  STORES.map((store) => [store.id, store]),
);

export function storeLabel(id: StoreId): string {
  return STORE_BY_ID[id]?.label || id;
}

/** The stores whose buyer messages can be read over an API. */
export const API_MESSAGE_STORES = STORES.filter((store) => store.messageSource === "api").map((store) => store.id);

/** The stores tracked from the notification emails. */
export const EMAIL_MESSAGE_STORES = STORES.filter((store) => store.messageSource === "email").map((store) => store.id);

/** A blank store panel row, used before the accounts are read. */
export function blankStoreStatus(store: StoreDefinition): StoreStatus {
  return {
    id: store.id,
    label: store.label,
    state: "not_connected",
    apiName: store.apiName,
    messageSource: store.messageSource,
    sendMode: store.sendMode,
    detail: store.note,
    connectSteps: store.connectSteps,
    inboxUrl: store.inboxUrl,
    unanswered: 0,
    checkedAt: new Date().toISOString(),
  };
}
