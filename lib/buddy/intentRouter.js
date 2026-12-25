// Deterministic handoff to existing in-app workflows. Posting intent is deliberately
// left with the proposal/confirmation tools in brain.ts; this router never publishes.
//
// A workflow starts only when Josh gives a clear command ("make a listing from a
// photo"). Mentioning a word is not a command: "the video looks great" and "how
// many drafts do I have" are ordinary questions and go to the buddy. Every pattern
// is therefore anchored to the start of the sentence, after polite openers.
const {POLITE}=require('./navigation');

const MAKE='(?:make|create|build|generate|start|do|produce|set\\s+up|put\\s+together|help(?:\\s+me)?\\s+(?:with|make|create|build)|i\\s+(?:need|want))';
const SHOW='(?:show|open|view|see|check|list|find|pull\\s+up)(?:\\s+me)?(?:\\s+all)?(?:\\s+(?:my|the|our))?(?:\\s+all)?';
// Up to four describing words between the verb and the thing, never a joining
// word, so "make a note that the video is dark" is not a request for a video.
const GAP='(?:\\s+(?!(?:that|which|who|about|when|if|because|sure|for|of|to|from|with|and|but|is|was|note|list|money)\\b)[\\w\'-]+){0,4}?';
const command=(body)=>new RegExp(`^${body}`,'i');

const HANDOFFS=[
 // Asked BEFORE the publish-word guard: "where should I post this" is a
 // question about destinations, not a command to publish anything. The tab
 // only recommends — nothing posts without Joshua's tap.
 {id:'where_to_post',preGuard:true,match:command('(?:where\\s+(?:can|should|do|would)\\s+i\\s+post|where.?s\\s+the\\s+best\\s+place\\s+to\\s+post|which\\s+(?:groups?|places?|communities|subreddits?)\\s+(?:should|can|do)\\s+i\\s+post)'),path:'/social?tab=where-to-post',label:'Open Where to post',reply:'The Where to post tab ranks communities for that item with their rules, join links and a warm-up checklist. Nothing posts by itself.'},
 {id:'sourcing_search',match:command('(?:find\\s+(?:me\\s+)?(?:a\\s+|some\\s+)?cheap(?:est)?|where\\s+(?:can\\s+i|to)\\s+buy\\s+(?:the\\s+)?cheapest|cheapest\\s+source\\s+for)\\s+(.{2,120})'),label:'Open Sourcing Finder',reply:'I’ll compare real source offers and verified sold comps in the Sourcing Finder. Nothing will be purchased.',pathFor:(match)=>`/sourcing?q=${encodeURIComponent(String(match[1]||'').replace(/[?.!]+$/,'').trim())}`},
 {id:'broken_listings',match:command('(?:(?:fix|repair|check|find|show|list|what(?:\'s| is| are)?|which)\\b(?:.{0,40}\\b(?:broken|bad)\\b.{0,30}\\blistings?|.{0,20}\\b(?:wrong|problems?)\\s+(?:with\\s+|in\\s+)?(?:my\\s+|the\\s+)?listings)\\b|(?:my\\s+|the\\s+)?(?:broken|bad)\\s+listings?$)'),reply:'I’ll check active listings for $0.01 prices and missing photos, then show fixes for your approval.'},
 {id:'posting_phone_alerts',match:command('(?:(?:show|open|view|see|check|list|find|read|run|test|what(?:\'s| is| are)?|which|did)\\b.{0,65}\\b(?:phone\\s+(?:alerts?(?:\\s+history)?|notifications?(?:\\s+history)?|history)|posting[- ]login\\s+alerts?|social[- ]login\\s+alerts?)\\b|(?:phone\\s+(?:alerts?(?:\\s+history)?|notifications?(?:\\s+history)?|history)|posting[- ]login\\s+alerts?)$)'),reply:'I’ll look up the posting-login phone alerts. Nothing will be posted to a site.'},
 {id:'variation',match:command(`${MAKE}${GAP}\\s+(?:multi[- ]?)?variations?\\b`),reply:'Attach the photos in chat. Each different product or set from the same brand becomes one option. I can group up to 50; I will read the brand, set, size, color and condition before saving a private draft. Nothing goes live.'},
 {id:'photo_listing',match:command(`(?:(?:${MAKE}|write|draft)${GAP}\\s+(?:listing|draft)\\s+(?:from|with|using|out\\s+of)\\s+(?:\\S+\\s+){0,3}(?:photo|picture|pic)s?\\b|(?:${MAKE}\\s+(?:a\\s+)?|start\\s+(?:a\\s+)?)photo\\s+listing\\b|turn\\s+(?:\\S+\\s+){0,2}(?:photo|picture|pic)s?\\s+into\\s+(?:a\\s+)?(?:listing|draft)\\b)`),reply:'Attach the item photo here and I will read it into a draft. I will not post it without your confirmation.'},
 {id:'drafts',match:command(`${SHOW}\\s+(?:saved\\s+|listing\\s+)?(?:drafts?|saved\\s+listings?)$`),path:'/channels/create-listing',label:'Open Listings and drafts',reply:'Your drafts are on the listings page. Tap below to open them.'},
 {id:'storefronts',match:command(`${SHOW}\\s+(?:storefronts?|shops?|marketplace\\s+accounts)$`),path:'/storefronts',label:'Open Storefronts',reply:'Your storefronts are on one page. Tap below to open it.'},
 {id:'stock_sync',match:command('(?:(?:run|start|do)\\s+(?:a\\s+|the\\s+)?)?(?:re-?sync|sync|synchroni[sz]e|refresh)\\s+(?:up\\s+)?(?:all\\s+)?(?:my\\s+|the\\s+|our\\s+)?(?:\\w+\\s+)?(?:stock|inventory|quantity|quantities|counts?)\\b|^(?:run|start|do)\\s+(?:a\\s+|the\\s+)?(?:stock|inventory)\\s+sync\\b'),path:'/stock',label:'Open Stock',reply:'I have not synced anything yet. Tap below to open Stock, then choose the connected account and run its sync there.'},
 // Asked BEFORE the publish-word guard: "post my tcgplayer upload file" is a
 // request for the file screen, not a command to publish anything — the screen
 // only builds a CSV that downloads; Joshua uploads it in the Seller Portal.
 {id:'tcgplayer_upload',preGuard:true,match:command('(?:(?:post|make|get|open|download|send|build|create|give|show|grab|pull)\\s+(?:me\\s+)?(?:my\\s+|the\\s+|a\\s+)?){0,3}tcgplayer\\s+(?:upload|csv|file)|upload\\s+(?:the\\s+|a\\s+|my\\s+)?(?:file|csv)\\s+to\\s+tcgplayer'),path:'/tcgplayer-upload',label:'Open the TCGplayer upload file screen',reply:'The TCGplayer upload screen builds the CSV you download and upload yourself — nothing goes to TCGplayer from here.'},
 {id:'commercial',match:command(`${MAKE}${GAP}\\s+(?:commercial|product\\s+ad|promo\\s+video)\\b`),path:'/storefronts',label:'Open the commercial maker',reply:'The commercial maker is on the Storefronts page. It creates a local video only; it does not post.'},
 {id:'video',match:command(`${MAKE}${GAP}\\s+(?:video|reel)\\b`),path:'/social',label:'Open the video tools',reply:'The video tools are on the Social page. Nothing posts until you approve it.'},
];

function routeIntent(text){
 const value=String(text||'').replace(/[’]/g,"'").replace(/\s+/g,' ').trim();
 if(!value)return null;
 const said=value.replace(POLITE,'').replace(/[\s,]+(?:please|now|for me|thanks|thank you)(?=[.!?]*$)/i,'').replace(/[.!?]+$/,'').trim();
 // Question-shaped handoffs (e.g. "where should I post this") run before the
 // publish-word guard, which exists to keep commands like "post this on eBay"
 // with the proposal tools — never with a destination recommender.
 for(const handoff of HANDOFFS){
  if(!handoff.preGuard)continue;
  const match=handoff.match.exec(said);
  if(match)return {...handoff,...(handoff.pathFor?{path:handoff.pathFor(match)}:{})};
 }
 if(/\b(post|publish|list live|sell on|send to marketplace)\b/i.test(value))return null;
 for(const handoff of HANDOFFS){
  if(handoff.preGuard)continue;
  const match=handoff.match.exec(said);
  if(match)return {...handoff,...(handoff.pathFor?{path:handoff.pathFor(match)}:{})};
 }
 return null;
}
module.exports={routeIntent,HANDOFFS};
