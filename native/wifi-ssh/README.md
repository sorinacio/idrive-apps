# wifi-ssh

A debugging aid: while this tool is installed, the head unit's root SSH can
be reached from the network the Store's uplink (`mgu-uplink`) joined, such as
a home Wi-Fi. Remove the tool from the Store when done; that closes it.

Anyone on that network who holds the unit's root key gets in, so install it
only on a network you trust and only for as long as you need it.

## The switch

The SSH Wi-Fi app (`apps/robertn_wifi_ssh`) switches it on and off and shows
where it is open. It is on after an install until switched off; the switch
is kept in `/var/opt/wifi-ssh/state.json` across restarts. The app writes
`on` or `off` to `/dev/shm/wifi-ssh/request` (the folder is
`root:tm_oap_app`, 2770); the service takes it within a second and keeps
`/dev/shm/wifi-ssh/status.json`: `{ on, open, interface, ip, network, kind,
ports, updated, error }`, every 3 s. Off: no rules, no relay.

## What it does

`wifi-ssh.service` runs `wifi_ssh.js run` as root:

- For every interface `mgu-uplink` guards (the `iifname`s of its
  `table inet mgu_uplink` input chain), one rule
  `iifname "<if>" tcp dport { 22, 2222 } accept comment "wifi-ssh"` at the
  top of that chain and of the unit's own `ip filter input` chain, checked
  every 3 s: `mgu-uplink` writes its table anew when the interface or the
  lease changes, and a ruleset load of the unit's firewall drops ours.
  Replies leave through both output chains' accept of established
  connections.
- A relay on port 2222 to the unit's sshd, wherever it listens (from
  `/proc/net/tcp`), for an sshd bound only to the ENET and hotspot addresses.

At stop (and in `ExecStopPost`, `wifi_ssh.js close`) every rule tagged
`wifi-ssh` is removed. Without an uplink nothing is open.

## Connecting

The journal says the address: `journalctl -u wifi-ssh` →
`open on wlan0 (wlan0 192.168.0.57): ssh root@192.168.0.57, or -p 2222`.

```
ssh -i <root key> -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null root@<address>
ssh -i <root key> -p 2222 ... root@<address>     # through the relay
```

The unit's host key changes at every start.
