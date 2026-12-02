# Running the phone AI on the laptop

The laptop runs everything: the AI app on Windows, and the phone exchange (Asterisk) inside Ubuntu on the same laptop. For a dedicated office computer instead, see [PHONE-SETUP.md](PHONE-SETUP.md).

## Part 1: now (anywhere with internet)

1. **Turn on Linux.** Click Start, type `PowerShell`, right-click it and choose **Run as administrator**. Click **Yes** when Windows asks. Then run:
   ```
   wsl --install -d Ubuntu
   ```
   When it finishes, **restart the laptop**.
2. **Create the Ubuntu user.** After the restart an Ubuntu window opens (or open **Ubuntu** from the Start menu). Choose a username and password, and remember the password.
3. **Install the phone exchange.** In the project folder (`C:\Users\abdul\aiOp`), run:
   ```
   npm run laptop:asterisk
   ```
   It should end with "Asterisk is ready."
4. **Turn on speech and the phone line** in `.env`:
   ```
   AZURE_SPEECH_KEY=...
   AZURE_SPEECH_REGION=...
   PHONE_ENABLED=true
   ```
   Restart the app (Ctrl+C, then `npm start`).
5. **Self-test.** Open http://localhost:3000, go to **Phone calls**, type `selftest` as the number and press **Call**. A fake customer inside Asterisk answers. The AI's greeting and the fake customer saying "hello world" should show in the call's conversation. This checks Asterisk, the AI and speech together, without the Uztelecom line.

## Part 2: at the office

You need to know **which port of Uztelecom's equipment** the cable goes into. The script finds the gateway address by itself.

**No cable needed** if Uztelecom gives you an internet SIP account (a login and password) instead. Put `SIP_USERNAME`, `SIP_PASSWORD` and their server address (`SIP_SERVER`) in `.env`, run `npm run laptop:asterisk`, and skip steps 1–2 below; run `deploy\laptop\start.cmd` instead. The laptop then works from any internet connection.

1. Connect the laptop's **Ethernet port** to that Uztelecom port with a cable. Keep Wi‑Fi on for the internet.
2. Open PowerShell **as administrator** and run:
   ```
   cd C:\Users\abdul\aiOp
   powershell -ExecutionPolicy Bypass -File deploy\laptop\office-setup.ps1
   ```
   This script:
   - keeps the laptop awake on the charger (the lid can be closed)
   - gives the Ethernet port your Uztelecom address and finds the gateway (if it can't, ask Uztelecom and add `-Gateway <address>` to the command)
   - lets Uztelecom's calls through the firewall
   - starts the AI automatically every time you log in

   It should end with **"OK: Uztelecom answers."**
3. **Log out and back in.** Two minimized windows start: "Asterisk" and "Dunyo Taxi AI". Don't also run `npm start`, or the two copies will clash.
4. **Call your taxi number from a mobile.** The AI should answer. Then try **Phone calls → Call** with your own mobile number.

## Every day

- Keep the laptop at the office, **on the charger**, with the Uztelecom cable plugged in and Wi‑Fi connected.
- If it restarts, log in. Everything starts by itself.
- In **Settings → Windows Update → Advanced options → Active hours**, set your working hours so updates don't restart the laptop during work.

If something doesn't work, the troubleshooting table at the end of [PHONE-SETUP.md](PHONE-SETUP.md) applies to the laptop too. To watch Asterisk live, run `wsl -d Ubuntu -u root -- asterisk -rvvv`.
