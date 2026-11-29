# Third-party notices for Commander extensions

S33 uses a Commander-owned parser for the API range operators `^`, `~`, `>=`
and `<`, exact versions, and whitespace-separated conjunctions. The host offers
a stable integer API version, so this subset needs no external semver dependency
and keeps the extension schemas within the existing core import boundary.
