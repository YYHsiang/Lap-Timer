# Formula Student Lap Timer

Photoeye gates on the track send beam breaks over LoRa to a master board on the PC. The desktop app turns them into Skidpad and AutoX times.

Board and desktop detail is in [Hardware/HARDWARE_DATASHEET.md](Hardware/HARDWARE_DATASHEET.md) and [Software/SOFTWARE_DATASHEET.md](Software/SOFTWARE_DATASHEET.md).

1. [What you need](#what-you-need)
2. [Open the desktop app](#open-the-desktop-app)
3. [First-time board setup](#first-time-board-setup)
4. [Setup with Fotek A3T-10MX](#setup-with-fotek-a3t-10mx)
5. [Run a session](#run-a-session)

## What you need

**Once per system**

| Qty | Item | Use |
|-----|------|-----|
| 1 | Master PCB | Stays on the PC over USB-C |
| 1 | PC | Runs the desktop app |
| 2 | USB-C **data** cable | Master and slave to the PC. A charge-only cable shows no COM port |
| 2 | Jumper wire | GPIO 33 and GND, only while syncing |

**Per gate**

Skidpad uses one gate. AutoX uses one gate for start/finish, plus one for each extra split.

| Qty | Item | Use |
|-----|------|-----|
| 1 | Slave PCB with `R14` changed to 160 kOhm | Reads the photoeye receiver |
| 1 | Fotek A3T-10MX transmitter and receiver | The beam |
| 1 | PDC004 | Takes 12 V from the power bank for the transmitter |
| 1 | **PD power bank with 15 V output** | Slave PCB and photoeye receiver |
| 1 | **PD power bank with 12 V output** | Photoeye transmitter, through the PDC004 |

- Check the output list printed on each power bank. Not every PD bank has 12 V.
- `R14` is 39 kOhm on a standard board, which limits it to 12 V. That does not power the A3T-10MX receiver. Only one board has been changed so far, so label it. Every extra gate needs its own changed board.

## Open the desktop app

There is no installer. The app runs from this repository.

**First time only**

1. Install [Node.js](https://nodejs.org) LTS and [Git](https://git-scm.com).
2. Open PowerShell and run:

```powershell
git clone https://github.com/YYHsiang/Lap-Timer.git
cd Lap-Timer/Software/Lap_Timer_Desktop
npm install
```

**Every time**

In the `Software/Lap_Timer_Desktop` folder, run:

```powershell
npm run dev
```

The app opens on **Devices**. Keep the PowerShell window open, because closing it closes the app.

Close any serial monitor first. Only one program can use a COM port at a time.

## First-time board setup

Skip this for a board that already has a role and a device code.

1. Connect the board USB-C to the PC. On **Devices**, press **Add device**, select its COM port, press **Connect**, then **Done**.
2. A new board is marked **New** and **Needs initialize**. Open its card, choose **Master** or **Slave**, and press **Initialize**.
3. For a slave, keep the master connected too. Open the slave card, press **OTAA**, then **Activate OTAA**. This joins the slave to the master over LoRa.

## Setup with Fotek A3T-10MX

Use the board USB-C for the PC. Leave the Teensy Micro-USB unplugged while board USB-C is powered.

A board loses its clock when it loses power. Keep the master on the PC for the whole session, and sync a slave again each time it has been unplugged.

1. Connect the master USB-C to the PC. On **Devices**, add it with **Add device**, or press **Reconnect all** if it is already listed.

```mermaid
flowchart LR
  master["Master PCB"] --- pc["PC"]
```

2. Open **Time Sync → 1. Set master clock** and press **Set from PC**. Wait for **Set**. This writes the PC clock to the master only. If you set it again later, every slave needs a new sync.
3. Connect the slave USB-C to the PC. On **Devices**, add it the same way. Leave it on the PC only if you run the optional block below.

```mermaid
flowchart LR
  master["Master PCB"] --- pc["PC"]
  slave["Slave PCB"] --- pc
```

> **Optional: drift compensation.** Join master and slave GPIO 33 and GND. On **Time Sync**, open **Drift compensation (optional)**, select that slave, choose **Quick (3 min)** and press **Measure drift**. Then press **Apply compensation**, or **Discard** to throw the fit away. Disconnect GPIO 33 when it finishes. The correction is saved on the slave.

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

5. On **Time Sync → 2. Sync photoeyes**, wait until that slave's **LoRa** capsule is no longer gray.
6. Rejoin GPIO 33 and GND. Select the slave and press **Sync now**. Wait until it shows **Synced**.

```mermaid
flowchart LR
  master["Master PCB"] --- pc["PC"]
  slave["Slave PCB"] --- bank15["PD 15 V power bank"]
  master ---|"pin 33 / GND"| slave
```

7. Disconnect the GPIO 33 and GND wire. Leave the slave on its power bank.
8. Repeat steps 3 to 7 for each extra slave.
9. Place the slaves on the track and connect the photoeyes.

```mermaid
flowchart LR
  tx["Photoeye transmitter"] --- pdc["PDC004"] --- bank12["PD 12 V power bank"]
  rx["Photoeye receiver"] --- slave["Slave PCB, R14 changed to 160 kOhm"] --- bank15["PD 15 V power bank"]
  master["Master PCB"] --- pc["PC"]
```

> **3. Check** on Time Sync compares the clocks with one pulse on GPIO 33. It needs the slave on the PC over USB, so use it as a bench test. Moving the slave to its power bank afterwards restarts its clock, and it needs a new sync.

## Run a session

Gate edges are not timed until you open a timer. Only the timer you opened last records.

**Skidpad**

1. Open **Timer → Skidpad**.
2. Press the sensor button on the track and assign the start/finish slave.
3. Break the beam. The first hit starts the run.

**AutoX**

1. Open **Timer → AutoX**. If the course is locked, press **Edit course**.
2. Press **+** on the track to add a split. Click each pin to assign its slave.
3. Press **Done**. The first start/finish hit opens the lap.

To save the results, open **Logs** and press **Export CSV**. Turn on **Gate edges only** before sharing a file, because a full export contains the LoRaWAN keys.
