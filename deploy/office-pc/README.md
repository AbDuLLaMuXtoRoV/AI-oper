# Office computer (phone bridge) in Bukhara

A Windows 11 computer at the office, cabled to the Uztelecom box, runs the phone line and the AI. It's managed from Tashkent through Tailscale (a free private network).

## In Tashkent (you)

1. **Tailscale:** create a free account at tailscale.com and install Tailscale on your laptop. In the admin console go to **Settings → Keys → Generate auth key** (tick *Reusable* and *Pre-approved*), then put it in `.env` as `TAILSCALE_AUTHKEY=`.
2. **Speech key:** put it in `.env` (Azure: `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`).
3. **Build the package:** `npm run office-package`. This creates `dist\dunyo-taxi-office.zip`. It contains your API keys, so send it **privately** to the one person in Bukhara.

## In Bukhara (instructions to send, in Russian)

```
1. Подключите компьютер кабелем к порту IPTV/SIP на коробке Uztelecom. Интернет (Wi-Fi или второй кабель) тоже нужен.
2. Распакуйте архив dunyo-taxi-office.zip в папку C:\DunyoTaxi
3. Откройте папку C:\DunyoTaxi\deploy\office-pc и дважды нажмите SETUP.cmd. На вопрос Windows нажмите «Да».
4. Когда установка попросит перезагрузку — нажмите Enter. После перезагрузки войдите в Windows: установка продолжится сама (снова нажмите «Да»).
5. В конце на экране будет адрес вида http://100.x.x.x:3000 — сфотографируйте экран и отправьте в Ташкент.
Компьютер должен быть всегда включён. Если что-то пошло не так — сфотографируйте окно и отправьте.
```

## After setup

- **Dispatcher screen** from Tashkent (with Tailscale running on your laptop): open the `http://100.x.x.x:3000` address from the photo.
- **Remote fixes:** `ssh <windows-user>@dunyo-taxi-office` from your laptop. The package carries your laptop's SSH key, so no password is needed.
- **Power cuts:** the AI starts when someone logs in to Windows. So it comes back by itself after a power cut, turn on automatic login with Microsoft's free *Autologon* tool, and set the BIOS option "power on after AC loss" if there is one.
- **Setup log:** if something fails, `C:\DunyoTaxi\setup-log.txt` has every step.
