"use strict";
// Explicitly reviewed only: bodyless, credential-free GETs rejected by an auth/cron gate before work.
const LOCKED_DOORS = [
  {
    "id": "route:/api/buddy/connection-health",
    "path": "/api/buddy/connection-health",
    "method": "GET",
    "sourceFile": "pages/api/buddy/connection-health.js",
    "guardLine": 9,
    "guard": "requireSession",
    "proof": "Bodyless signed-out GET returns before protected work at the requireSession gate on line 9."
  },
  {
    "id": "route:/api/channels",
    "path": "/api/channels",
    "method": "GET",
    "sourceFile": "pages/api/channels/index.js",
    "guardLine": 11,
    "guard": "requireSession",
    "proof": "Bodyless signed-out GET returns before protected work at the requireSession gate on line 11."
  },
  {
    "id": "route:/api/channels/status",
    "path": "/api/channels/status",
    "method": "GET",
    "sourceFile": "pages/api/channels/status.js",
    "guardLine": 13,
    "guard": "requireSession",
    "proof": "Bodyless signed-out GET returns before protected work at the requireSession gate on line 13."
  },
  {
    "id": "route:/api/channels/ebay/policies",
    "path": "/api/channels/ebay/policies",
    "method": "GET",
    "sourceFile": "pages/api/channels/ebay/policies.js",
    "guardLine": 25,
    "guard": "if (!userAccessToken)",
    "proof": "Bodyless signed-out GET returns before protected work at the Missing session gate on line 25."
  },
  {
    "id": "route:/api/checker",
    "path": "/api/checker",
    "method": "GET",
    "sourceFile": "pages/api/checker.ts",
    "guardLine": 184,
    "guard": "requireSession",
    "proof": "Bodyless signed-out GET returns before protected work at the requireSession gate on line 184."
  },
  {
    "id": "route:/api/cron/checker",
    "path": "/api/cron/checker",
    "method": "GET",
    "sourceFile": "pages/api/cron/checker.ts",
    "guardLine": 10,
    "guard": "constantTimeEqual",
    "proof": "Bodyless signed-out GET returns before protected work at the constantTimeEqual gate on line 10."
  },
  {
    "id": "route:/api/empire/builders",
    "path": "/api/empire/builders",
    "method": "GET",
    "sourceFile": "pages/api/empire/builders.js",
    "guardLine": 15,
    "guard": "requireEmpireKey",
    "proof": "Bodyless signed-out GET returns before protected work at the requireEmpireKey gate on line 15."
  },
  {
    "id": "route:/api/empire/checker",
    "path": "/api/empire/checker",
    "method": "GET",
    "sourceFile": "pages/api/empire/checker.js",
    "guardLine": 9,
    "guard": "requireEmpireKey",
    "proof": "Bodyless signed-out GET returns before protected work at the requireEmpireKey gate on line 9."
  },
  {
    "id": "route:/api/empire/event",
    "path": "/api/empire/event",
    "method": "GET",
    "sourceFile": "pages/api/empire/event.js",
    "guardLine": 10,
    "guard": "requireEmpireKey",
    "proof": "Bodyless signed-out GET returns before protected work at the requireEmpireKey gate on line 10."
  }
];
module.exports={LOCKED_DOORS};
