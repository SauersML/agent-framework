- `getHostModeStatus()` has `rearmWaits`: how many of its `gatedRequests` are
  failed turns that only wait, in a provider hold, to be sent again
  (`exhaustedTurnRearmMs`). By default such a wait lasts 2, 8 and 32 minutes,
  and a host can set hours. A host that reads `gatedRequests` to tell whether
  an agent is idle can subtract it: a `stop()` drops the wait anyway. A wake
  that waits in the same hold still counts in `gatedRequests` alone.
