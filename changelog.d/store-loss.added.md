- A start and `agent-framework-recover` pass on what chronicle says when a
  store has lost records that it had promised to keep: on stderr, and at a
  start also as an ops alert (`store-loss`). Chronicle says so to one open
  only. Chronicle 0.8.1 doesn't yet, and nothing changes with it. A host that
  opens the store itself asks its own handle (`recovery().missing`).
