# Formula Student Lap Timer

## Setup with Fotek A3T-10MX

Board and desktop detail is in [Hardware/HARDWARE_DATASHEET.md](Hardware/HARDWARE_DATASHEET.md) and [Software/SOFTWARE_DATASHEET.md](Software/SOFTWARE_DATASHEET.md).

Use the board USB-C for the PC. Leave the Teensy Micro-USB unplugged while board USB-C is powered.

1. Connect the master USB-C to the PC. On **Devices**, add it as master.

```mermaid
flowchart LR
  master["Master PCB"] --- pc["PC"]
```

2. Open **Time Sync → PC** and press **Sync from PC**. Wait for **Synced**. This writes the PC clock to the master only.
3. Connect the slave USB-C to the PC. On **Devices**, add it as slave. Leave it on the PC only if you run the optional block below.

```mermaid
flowchart LR
  master["Master PCB"] --- pc["PC"]
  slave["Slave PCB"] --- pc
```

> **Optional.** Join master and slave GPIO 33 and GND. On **Time Sync → Wired**, select that slave, run **Drift compensate**, Quick (3 min), then **Apply compensation**. **Discard** throws the fit away. Disconnect GPIO 33 when it finishes.

```mermaid
flowchart LR
  pc["PC"] --- master["Master PCB"]
  pc --- slave["Slave PCB"]
  master ---|"pin 33 / GND"| slave
```

4. Separate GPIO 33. Unplug the slave from the PC and power it from the PD 15 V bank. The master is still powered from the PC, and a joined pin 33 can feed the slave MCU while its rail is down.

```mermaid
flowchart LR
  master["Master PCB"] --- pc["PC"]
  slave["Slave PCB"] --- bank15["PD 15 V power bank"]
```

5. On **Time Sync → Wired**, wait until that slave's LoRa capsule is up.
6. Rejoin GPIO 33 and GND, then run **Sync clocks only**.

```mermaid
flowchart LR
  master["Master PCB"] --- pc["PC"]
  slave["Slave PCB"] --- bank15["PD 15 V power bank"]
  master ---|"pin 33 / GND"| slave
```

7. Disconnect the GPIO 33 and GND wire.
8. Place the slaves on the track and start using. On **Skidpad**, assign the start/finish slave on the sensor button and break the beam. On **AutoX**, press **Edit course**, assign each gate, then press **Done**. The lap listens after that, and the first start/finish hit opens it.

```mermaid
flowchart LR
  tx["Photoeye transmitter"] --- pdc["PDC004"] --- bank12["PD 12 V power bank"]
  rx["Photoeye receiver"] --- slave["Slave PCB, R14 = 160 kOhm"] --- bank15["PD 15 V power bank"]
  master["Master PCB"] --- pc["PC"]
```
