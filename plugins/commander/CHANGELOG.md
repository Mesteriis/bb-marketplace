# Changelog

## Unreleased

- BB hosts: the endpoint list reports each host's own case sensitivity (a Linux host was shown as case-insensitive until it was first opened), and hides hosts that are disconnected or not active.
- A host that drops while a chunk is written or a temporary file is created now gives `outcome_unknown` (it was `connection_failed`, a final failure), so the retry cleans the abandoned temporary file.

## 0.1.0

- Added the experimental Commander page, plugin entry points, and checks for core and UI import boundaries.
