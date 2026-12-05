# Cached official lists for the can-and-can't-sell check

Fetched 2026-12-05, America/New_York, from public pages. No keys.

- `sources.json` — the official URLs and the fetch date
- `ebay-policies.json` — rules taken only from those eBay US policy pages (source URL on every rule)
- `vero-profiles.json` — the official VeRO participant profile list from https://www.ebay.com/sellercenter/resources/verified-rights-owner-profiles (1,159 profiles). The official page says this is not a complete list of all brands with IP rights on eBay.

Recalls are not cached. The checker queries the public CPSC API at check time.

To refresh the lists, re-fetch the URLs in `sources.json` and update the rules and profile file, keeping the new `fetchedAt` date. Do not invent rules that are not on the official page.
