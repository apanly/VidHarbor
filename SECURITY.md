# Security Policy

## Supported Versions

Only the latest release on the default branch receives security fixes.

## Deployment Boundary

VidHarbor has no authentication, authorization, user isolation, or public-network security boundary. It is intended for a single user on localhost or a trusted private network. Do not expose the application port directly to the public internet.

The SQLite database may contain plaintext proxy credentials. The read-only database page can display those values to anyone who can reach the application.

## Platform credentials

Anyone who can reach VidHarbor can initiate downloads using configured accounts. Restrict network access before adding credentials.

- Protect `/data/cookies/` and its backups. Authorization Management stores video service credentials there.
- Mount optional Kugou and NetEase Music Cookie files read-only outside the repository, database and download directories. Set `VIDHARBOR_KUGOU_COOKIE_FILE` or `VIDHARBOR_NETEASE_COOKIE_FILE` to the path inside the container. Keep raw values out of Compose files, screenshots and reports.
- A music selection signature protects the selected recording from modification. It does not authenticate the caller or grant rights to a track.

## Reporting a Vulnerability

Use GitHub private vulnerability reporting from the repository's **Security** tab. Include the affected version, reproduction steps, impact, and any proposed mitigation.

Do not open a public issue containing an undisclosed vulnerability, credentials, private media URLs, database contents, or exploit details. Security reports are handled on a best-effort basis; no response-time guarantee is provided.
