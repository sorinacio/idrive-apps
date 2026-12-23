# Changelog

## Unreleased

## 0.2.0

The phone draws the map at the size it has on the whole cluster, so it is as sharp as on the centre screen, no longer BMW's small map scaled up. The app declares a map layout of its own for Maps on cluster 0.18.0 and later (CarPlay and Android Auto): turning the app off or on no longer makes the phone reconnect. Maps on cluster's turn card shows at the top of the map, or at its bottom, as its Turn card setting says. Needs Maps on cluster 0.20.3 and Cluster renderer 0.11.90 of this fork. After installing it, the phone takes the new map size at its next connection; Android Auto, after updating from a Maps on cluster before 0.18.0, at the next start of the head unit.

## 0.1.1

BMW's speedometer and tachometer stay on the cluster around the map again: Cluster renderer fades the map out along the dials as it draws it, as the first version of the map on the whole cluster did, so it needs Cluster renderer 0.9.70 of this fork. The electric average consumption reads as BMW's on-board computer has it (14.9 kWh/100 km, not 149.4). A letter the BMW font would draw as a box is left out of the on-board computer's pages, and the app's log names it.

## 0.1.0

First version: the CarPlay or Android Auto map on the whole instrument cluster (KOMBI4), faded out along the dials, with the speed over the left dial and the on-board computer's pages on the right, turned with the BC button on the turn-signal stalk (held: the app on or off). A box on its page turns it on or off; it is on once installed. It asks for a map size of its own while on, so the phone keeps its cards inside the part of the map the driver sees. Needs Maps on cluster with the map on the cluster.
