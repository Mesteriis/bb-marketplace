# Changelog

## 0.1.0

- Added the experimental Commander page, plugin entry points, and checks for core and UI import boundaries.
- Added the S3-compatible storage provider (stage 2b): profiles with a Vault secret and a pinned certificate, the owner's connection check, direct and multipart writes, the capability matrix.
- Added the WebDAV provider (stage 2b): its own HTTPS client with a pinned certificate, files created by MOVE, replace and delete only after the owner's check, the capability matrix.
