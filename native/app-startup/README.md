# app-startup

The App startup app's service on the head unit (MGU). Root, node 8, `app-startup.service`.

| File | |
|---|---|
| `/dev/shm/app-startup/request` | the app's request (JSON `{id, action, args}`, by rename) |
| `/dev/shm/app-startup/status.json` | `{updated, last, apps: [...], customApps, memory}`; gone after a clean exit |
| `/var/opt/app-startup/settings.json` | `{autostart: {<app id>: autostart\|manually}, memory_mb}`: the kept choices |
| `/var/opt/app-startup/log/app-startup.log` | the last 200 actions |

Actions: `autostart {app, on}`, `memory {mb, keep}`, `memory_default {}`.

- **Automatic start:** a Store app's start type is its `-appStartType` in the app manager's
  `/var/opt/public/oap/oap_12201/data/custom_apps.json`, which mgu-deploy writes at each install or update and
  the app manager reads when it starts. The service changes only that key, only to `autostart` or `manually`,
  under mgu-deploy's own lock; it applies at the next start of the iDrive. The kept choices go in again at
  every boot (ExecStartPre, before the app manager) and whenever mgu-deploy rewrites the file.
- **Memory for apps:** BMW's `oap-memory.service` gives every iDrive app one cgroup with 1000 MB. The service
  sets 1000–1500 MB (never above memsw − 200 MB, never leaving the head unit under 400 MB free), for now or at
  every start (applied after `oap-memory.service`).
- It never stops or restarts an app, the app manager or the head unit, and never touches BMW's apps.

Uninstalling it leaves the start types as they are and the memory limit until the next start: switch the apps
back first.
