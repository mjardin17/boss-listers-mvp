// Deterministic handoff to existing in-app workflows. Posting intent is deliberately
// left with the proposal/confirmation tools in brain.js; this router never publishes.
const HANDOFFS=[
 {id:'broken_listings',match:/\b(?:fix|repair|check|find|show|what(?:'s| is)?)\b.*\b(?:broken|bad|wrong|problem(?:s)?)\b.*\blistings?\b|\b(?:broken|bad|wrong)\b.*\blistings?\b/i,reply:'I’ll check active listings for $0.01 prices and missing photos, then show fixes for your approval.'},
 {id:'variation',match:/\b(variation|multi[- ]?variation|sizes and colors|different sizes)\b/i,reply:'Attach the photos in chat. I can group up to 50 in the order you send them; choose how many photos belong to each option and I will read size, color and condition before saving a private draft.'},
 {id:'photo_listing',match:/\b(photo|picture)\b.*\b(listing|draft|sell)\b|\b(listing|draft|sell)\b.*\b(photo|picture)\b/i,reply:'Attach the item photo here and I will read it into a draft. I will not post it without your confirmation.'},
 {id:'drafts',match:/\b(drafts?|saved listings?)\b/i,path:'/channels/create-listing',reply:'Opening your existing drafts and listing tools.'},
 {id:'storefronts',match:/\b(storefronts?|shops?|marketplace accounts)\b/i,path:'/storefronts',reply:'Opening the existing storefront view.'},
 {id:'stock_sync',match:/\b(sync|synchroni[sz]e|refresh)\b.*\b(stock|inventory|quantity|counts?)\b|\b(stock|inventory)\b.*\b(sync|synchroni[sz]e)\b/i,path:'/stock',reply:'Opening Stock. Choose the connected account and run its existing sync there.'},
 {id:'commercial',match:/\b(commercial|product ad|promo video)\b/i,path:'/storefronts',reply:'Opening the existing commercial maker. It creates a local video only; it does not post.'},
 {id:'video',match:/\b(video|reel)\b/i,path:'/social',reply:'Opening the existing video tools. Nothing posts until you approve it.'},
];
function routeIntent(text){const value=String(text||'').trim();if(!value)return null;if(/\b(post|publish|list live|sell on|send to marketplace)\b/i.test(value))return null;return HANDOFFS.find(x=>x.match.test(value))||null;}
module.exports={routeIntent,HANDOFFS};
