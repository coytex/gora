# Gora backup

One plain copy of the owner's data on the server, `/srv/gora/backups/copy`, refreshed
in place every 3 days (`gora-backup.timer`). `deploy/server/deploy.sh` installs the
script and the timer on every deploy and refreshes the database + profile part before
it switches the container. There is no history, no second copy and no copy on the Mac.

| In the copy | From |
|-------------|------|
| `agents.db` | the live database (online `sqlite3 .backup`, `integrity_check` = ok) |
| `profile/`  | `/srv/gora/profile` minus the live DB, the shared-files index, logs, caches and agent worktrees |
| `files/`    | `/srv/gora/files` minus `node_modules` and other build caches |
| `updated`   | when each part was refreshed |

Code is not backed up: it is on GitHub.

Run it by hand: `systemctl start gora-backup.service` (log: `journalctl -u gora-backup`).

## Restore

```bash
docker stop gora-server
cp /srv/gora/backups/copy/agents.db /srv/gora/profile/data/agents.db
rm -f /srv/gora/profile/data/agents.db-wal /srv/gora/profile/data/agents.db-shm
rsync -a /srv/gora/backups/copy/profile/ /srv/gora/profile/
rsync -a /srv/gora/backups/copy/files/ /srv/gora/files/
chown gora:gora /srv/gora/profile/data/agents.db
docker start gora-server
```
