# Changelog

## Unreleased

## 0.1.1

An on/off switch for the SSH Wi-Fi app: on after an install (until switched off), saved across restarts. While off nothing is open and the relay is stopped. The status (on, open interfaces, network name, address, ports) goes to `/dev/shm/wifi-ssh/status.json` for the app, which asks through `/dev/shm/wifi-ssh/request`.

## 0.1.0

First version: while installed, the head unit's root SSH is open on the interfaces mgu-uplink guards (the Wi-Fi network it joined), on port 22 and through a relay on port 2222; removing the tool closes it.

