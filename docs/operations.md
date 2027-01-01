# Operation

[Русский](operations.ru.md) · [Back to the README](../README.md)

## Usage

1. Open the `https://app.DOMAIN/?setup=CODE` link from the installer output. The wizard in the browser asks for the
   server name, creates the administrator and checks that calls get through.
2. Invite friends: everyone has a personal invite link that can register 5 people (`INVITE_LIMIT`), and the invitee
   becomes a friend right away. Administrators have no limit.
3. The desktop app for Mac (Apple Silicon and Intel) and Windows: use the "Download app" button in the app, or get it
   from the [desktop](https://github.com/atriumchat/atrium/releases/tag/desktop) release. On first start it asks for the server
   address: paste `app.DOMAIN`. You can change it later from the tray menu: "Server address…".

There is no public API: HTTP and Socket.IO are the client's internal protocol, with no versioning and no
compatibility promises.

## Settings

Everything is in `deploy/.env`. The installer writes it; after editing it by hand, run `docker compose up -d` in `deploy/`.

| Variable | Default | What it does |
|---|---|---|
| `DOMAIN` | — | Root domain; the app is on `app.DOMAIN` |
| `SERVER_NAME` | `Atrium` | Server name until it's set in the browser |
| `TURN_HOST` | random | Subdomain of the call relay |
| `INVITE_CODE` | random | Code for the first account on an empty server |
| `APP_SECRET`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | random | Session signing and LiveKit keys; `livekit.yaml` is built from them |
| `ADMINS` | empty | Nicknames that become administrators while the server has none |
| `INVITE_LIMIT` | `5` | How many people one personal link can register |
| `UPLOAD_MB_PER_DAY` | `500` | How many megabytes of files one person can upload per day |
| `RELAY_ONLY` | off | `1`: all calls only through TURN on 443, no direct or UDP paths |
| `GUEST_MODE` | off | `1`: a public demo; whoever opens the app gets in at once as "Guest NNNN", no invite or password |
| `ATRIUM_PING_URL` | atriumcalls.app | Where a server with early access sends its weekly numbers (turned on by the admin, off by default) |
| `ATRIUM_REGISTRY`, `ATRIUM_VERSION`, `ATRIUM_APP_DIGEST`, `ATRIUM_CADDY_DIGEST` | from the release | Which images to run; written by the installer |

Don't edit `livekit.yaml` by hand: every install and update rewrites it from
[`deploy/livekit.yaml.tmpl`](../deploy/livekit.yaml.tmpl).

## Network and ports

| Port | Outside | Listener | Purpose |
|---|---|---|---|
| 22/tcp | yes, rate-limited | sshd | Access, key only |
| 80/tcp | yes | Caddy | Certificate issuance, redirect to HTTPS |
| 443/tcp | yes | Caddy layer4 | Sites and TURN over TLS, SNI routing |
| 443/udp | yes | LiveKit | TURN over UDP (HTTP/3 is off for it) |
| 7881/tcp | yes | LiveKit | Media over TCP |
| 50000–60000/udp | yes | LiveKit | Direct media |
| 8443/tcp | no | Caddy | Sites behind layer4, with PROXY protocol |
| 8000/tcp | no, 127.0.0.1 | app | API, Socket.IO, web client |
| 7880/tcp | no, 127.0.0.1 | LiveKit | Signaling, reached from outside through `/rtc` |
| 5349/tcp | no | LiveKit | TURN TLS, where layer4 sends it after TLS |
| 8081/tcp | no, 127.0.0.1 | Caddy | Cover page for the relay's name: layer4 sends its web requests here after TLS |

## Server maintenance

The install lives in `/opt/atrium`. Everything below runs from `deploy/`.

```bash
cd /opt/atrium/deploy
docker compose ps                  # what's running
docker compose logs -f app         # app logs; likewise livekit, caddy
journalctl -u atrium-backup         # nightly backup log
docker compose logs app | grep '"event"'   # sign-ins that failed, reset links, people removed, imports
```

- **Data:** `data/` (the `hangout.db` database, avatars, uploads and soundboard clips), secrets in `.env`, certificates in `caddy-data/`.
- **Backups:** a systemd timer at 04:30 server time, copies in `/root/atrium-backups/daily`, kept 14 days. Images are
  hard-linked between days, so 14 copies take about the space of one. With less than 1 GB of free disk, the backup is
  skipped and the log says so.

## Call monitoring and maintenance

- `GET /api/health/live` checks the process. `GET /api/health/ready` reads the database and returns 503 on SQLite errors. Check the container via `docker compose ps`. Neither check measures audio.
- Ask for the diagnostic ID shown in call quality, time and version. Search with `docker compose logs app | grep 'attempt=CODE'`. The first subscription and SDK recovery times are separate from audible interruptions.
- Before updates and again before starting containers, the installer checks LiveKit rooms. Retry after active calls end. If the check is unavailable the installer warns and can proceed. A new call can still start between the check and restart. Use a maintenance window. Set `ATRIUM_MAINTENANCE=1` to bypass the check during planned downtime.
- On an independent host, run `npm ci`, `npx --no-install playwright install chromium` and `node web/tests/probe.mjs` from the source root. Set `ATRIUM_PROBE_ORIGIN` (app HTTPS origin without trailing slash), `ATRIUM_PROBE_CHANNEL` (private voice channel ID) and two test session tokens `ATRIUM_PROBE_TOKEN_A` and `ATRIUM_PROBE_TOKEN_B` via a secret store. Use dedicated accounts and a dedicated room. The probe transmits test tones in both directions and exits nonzero on failure. Run again with `ATRIUM_PROBE_RELAY=1` to test TURN. Check both transport fields separately for TLS. Configure scheduling and alerts outside the app.

## Offsite copies and restore drills

Nightly copies include SQLite, avatars, uploads, soundboard clips and a SHA-256 manifest. Creation checks SQLite integrity and foreign keys. Restore verifies the manifest when present. Legacy copies without clips are incomplete. Keep current data including sound files before any rollback.

For offsite copies install restic, initialize a separate repository and configure `RESTIC_REPOSITORY`, `RESTIC_PASSWORD_FILE` and provider settings in root-only `/etc/atrium-backup.env`. Keep recovery credentials, keys and configuration separately off the host. Check `journalctl -u atrium-backup` and `restic snapshots --tag atrium` with the same settings. A failed upload fails the job. Configure remote retention and freshness alerts separately. Practice a restore on a clean host and verify sign-in, permissions, history, all media types and two-way voice.
