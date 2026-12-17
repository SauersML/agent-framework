- The inference log keeps large request and response bodies in pieces that later
  bodies share, so a turn adds about what is new in it, not its whole context
  again. The bodies are stored off the main thread, a moment after their entry,
  and a stop waits for them. Entries already stored are read as before. With
  chronicle 0.6 each body is still stored whole, and 0.6 can't read a body
  stored in pieces: to go back to it, close the store and run
  `tools/unchunk-blobs.py <store> --apply` from chronicle's repository first.
- `inference.inspect` says in a body's place when it's still being stored,
  missing or damaged, and shows the rest of the entry. A body that can't be
  stored no longer costs its entry or fails the turn.
