# NoteApp

Notes and checklists that open instantly, work without a network, and sync
between your devices through one small container on your own server.

## Run it

You need Docker with Compose, and a domain with HTTPS. Browsers only allow
offline apps on HTTPS.

1. Copy `.env.example` to `.env` and set a password.
2. Run `docker compose up -d --build`.
3. Point your reverse proxy at `127.0.0.1:8080`. With Caddy that is:

   ```
   notes.example.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```

   The proxy must send the `X-Forwarded-Proto` header. Caddy and Traefik do
   this themselves. For nginx, add
   `proxy_set_header X-Forwarded-Proto $scheme;` and
   `client_max_body_size 32m;`.
4. Open the address on each device, sign in, and install the app:
   - iPhone: Share, then **Add to Home Screen**. Sign in again inside the
     installed app, because it has its own storage.
   - Android and desktop Chrome: **Install app** in the browser menu.

## Back up

```
docker compose exec notes /noteapp backup /data/backup.db
docker compose cp notes:/data/backup.db ./notes-backup.db
```

The first command does not overwrite a file, so use a new name each time. To
restore `notes-backup.db` from the current folder:

```
docker compose stop
docker run --rm --volumes-from $(docker compose ps -aq notes) -v "$PWD:/backup" alpine sh -c \
  'rm -f /data/notes.db-* && cp /backup/notes-backup.db /data/notes.db && chown 65532:65532 /data/notes.db'
docker compose start
```

Devices notice an older database and send it what it is missing.

## How sync works

- Every edit is saved on the device first and sent when there is a connection.
- Each field and each checklist item syncs on its own, so edits to different
  parts of a note combine.
- If two devices change the same text, both versions are kept: note text as a
  second note, item text as a second item, and titles joined as "A / B".
- A note deleted on one device comes back if another device had unsent text
  in it.
- iPhones cannot sync a web app in the background. Edits made offline are sent
  the next time the app is open.

## Develop

`server/` is Go with SQLite. `web/` is Svelte with IndexedDB. You need Go 1.27
and Node 22.

```
cd web && npm ci && npm run build        # the server embeds this build
cd server && NOTEAPP_PASSWORD=development go run .
cd web && npm run dev                    # live reload, uses the server above
```

Checks: `go test ./...` in `server/`; `npm run check` and `npm test` in `web/`.
The web tests start the real server and sync simulated devices with it.
