# Office computer setup: phone line and maps

This connects the AI operator to a phone number, so it can answer calls to the taxi number and call customers back. It also runs your own map servers for address search and routes. It's written for whoever sets up the computer at the office.

```
customer's phone ──► Uztelecom SIP server ──► Asterisk ──AudioSocket──► AI app ──► Claude (AI)
                                              (this PC)                   │
                                                                          └──► Azure Speech
                                                                               (listens + speaks)
```

The Uztelecom SIP line uses private `10.x.x.x` addresses. It works only from a computer plugged into the line Uztelecom installed, not from a cloud server or another office PC.

## 1. What you need

- **A computer that stays on 24/7.** A mini PC is enough: **8 GB RAM, 128 GB SSD**, any recent CPU. It needs two network ports, or one port plus a USB Ethernet adapter: one for the Uztelecom SIP line, one for the internet. A UPS (battery backup) keeps it running through short power cuts.
- **Ubuntu Server 24.04.**
- **From Uztelecom:**
  - SIP server address
  - your static IP and its gateway
  - your phone number
  - whether they authorize by IP only or also by login/password
  - codec (G.711 A-law expected)
  - the number format for outgoing calls
- **A Claude API key** (`ANTHROPIC_API_KEY`).
- **An Azure Speech key.** In portal.azure.com, create a **Speech** resource (Speech service), pick a region such as *West Europe*, then copy **Key 1** and the **region**.

## 2. Network

Connect one port to the normal internet router and the other to the Uztelecom SIP port. Then edit `/etc/netplan/01-netcfg.yaml`. Port names come from `ip link`, and addresses come from Uztelecom:

```yaml
network:
  version: 2
  ethernets:
    enp1s0:                 # internet router
      dhcp4: true
    enp2s0:                 # Uztelecom SIP line
      addresses: [STATIC-IP/24]
      routes:
        - to: SIP-SERVER/32
          via: GATEWAY-FROM-UZTELECOM
```

Apply it with `sudo netplan apply`, then check both connections:

```bash
ping -c 3 SIP-SERVER        # must answer: the computer can reach Uztelecom
ping -c 3 api.anthropic.com # must answer: the computer has internet
```

## 3. Install

```bash
# Node.js 22+
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs git asterisk asterisk-modules

# The app
git clone https://github.com/AbDuLLaMuXtoRoV/AI-oper.git ~/ai-oper
cd ~/ai-oper && npm install
cp .env.example .env
```

Check that Asterisk has the two modules the app needs:

```bash
sudo asterisk -rx "module show like audiosocket"   # app_audiosocket.so must be listed
sudo asterisk -rx "module show like func_curl"     # func_curl.so must be listed
```

If either module is missing, the Ubuntu package was built without it. Install Asterisk 22 from source instead (docs.asterisk.org → Getting Started → Installing Asterisk From Source); it includes both.

## 4. Configure

Fill in `.env`:

| Setting | Value |
|---|---|
| `ANTHROPIC_API_KEY` | Claude key |
| `PHONE_ENABLED` | `true` |
| `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION` | from step 1, e.g. `westeurope` |
| `SIP_SERVER`, `SIP_LOCAL_IP`, `SIP_NUMBER` | from Uztelecom |
| `SIP_DIAL_PREFIX` | what goes before a 9-digit mobile number when calling out (`998`, `8`, or empty) |
| `AMI_SECRET` | any long random text |
| `PHONE_MODEL` | optional, e.g. `claude-sonnet-5-5` for faster replies on calls |

Generate the Asterisk config from `.env` and install it:

```bash
npm run asterisk-config
sudo cp -r /etc/asterisk /etc/asterisk.backup
sudo cp deploy/asterisk/generated/*.conf /etc/asterisk/
sudo systemctl restart asterisk
sudo asterisk -rx "pjsip show endpoints"     # "uztelecom" should be listed
sudo asterisk -rx "pjsip show contacts"      # should show Avail with a round-trip time
```

If Uztelecom requires a login and password, follow the note at the end of `deploy/asterisk/pjsip.conf` before generating.

Open the firewall to Uztelecom only:

```bash
sudo ufw allow from SIP-SERVER to any port 5060 proto udp
sudo ufw allow from SIP-SERVER to any port 10000:10200 proto udp
sudo ufw allow from 192.168.0.0/16 to any port 3000 proto tcp   # web screen, office network only
sudo ufw enable
```

## 5. Maps on this computer (free)

The app finds addresses with Nominatim and plans routes with OSRM, both built on OpenStreetMap data. The free public servers are for testing only: limited to 1 request per second, and the route server forbids commercial use. Run your own copies with Uzbekistan's map data. They're free and have no limits.

```bash
sudo apt install -y docker.io

# Address search. The first start imports Uzbekistan, which takes 30–60 minutes.
sudo docker run -d --restart unless-stopped --name nominatim   -e PBF_URL=https://download.geofabrik.de/asia/uzbekistan-latest.osm.pbf   -e REPLICATION_URL=https://download.geofabrik.de/asia/uzbekistan-updates/   -p 127.0.0.1:8080:8080 mediagis/nominatim:5.3

# Routes. Each step takes a few minutes.
mkdir -p ~/osrm && cd ~/osrm
wget https://download.geofabrik.de/asia/uzbekistan-latest.osm.pbf
sudo docker run --rm -v "$PWD:/data" ghcr.io/project-osrm/osrm-backend osrm-extract -p /opt/car.lua /data/uzbekistan-latest.osm.pbf
sudo docker run --rm -v "$PWD:/data" ghcr.io/project-osrm/osrm-backend osrm-partition /data/uzbekistan-latest.osrm
sudo docker run --rm -v "$PWD:/data" ghcr.io/project-osrm/osrm-backend osrm-customize /data/uzbekistan-latest.osrm
sudo docker run -d --restart unless-stopped --name osrm -p 127.0.0.1:5000:5000 -v "$PWD:/data"   ghcr.io/project-osrm/osrm-backend osrm-routed --algorithm mld /data/uzbekistan-latest.osrm
```

Check both, then add them to `.env`:

```bash
curl "http://127.0.0.1:8080/search?q=Labi+hovuz&format=json"                 # should list Labi Hovuz
curl "http://127.0.0.1:5000/route/v1/driving/64.420,39.773;64.481,39.775"     # should say "code":"Ok"
```

```
NOMINATIM_URL=http://127.0.0.1:8080
OSRM_URL=http://127.0.0.1:5000
```

New roads and places come in automatically through the replication feed. To refresh the route data, repeat the OSRM steps every few months.

## 6. Run the app as a service

Create `/etc/systemd/system/ai-oper.service`. Replace `USER` with the Linux user name:

```ini
[Unit]
Description=AI taxi operator
After=network-online.target asterisk.service

[Service]
User=USER
WorkingDirectory=/home/USER/ai-oper
ExecStart=/usr/bin/node --env-file=.env server.js
Restart=always

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now ai-oper
journalctl -u ai-oper -f     # should show "[phone] connected to Asterisk"
```

## 7. Test

1. `npm run test:phone` tests the app's phone code without the phone line. All checks should say PASS.
2. Call the taxi number from a mobile. The AI should greet you within a second or two.
3. Open `http://THIS-PC-IP:3000` from an office computer and go to **Phone calls**. Enter your own mobile number and press **Call**. Answer, and the AI starts talking. The screen shows the conversation and the order on the map as it happens.

## Troubleshooting

| What happens | Check |
|---|---|
| Phone calls screen says "Not connected to Asterisk" | Asterisk is running (`systemctl status asterisk`), and `AMI_SECRET` in `.env` matches `/etc/asterisk/manager.conf`. Restart the app after changes. |
| Outgoing call ends straight away as "call failed" | `sudo asterisk -rvvv`, place a call, and read the SIP error. Usually the number format: try another `SIP_DIAL_PREFIX`. |
| Call connects but nobody hears anything | Firewall ports 10000–10200, or a codec mismatch (ask Uztelecom which codec they use). |
| Incoming calls get "service unavailable" | The app isn't running, or func_curl is missing (step 3). |
| AI doesn't understand callers | The Azure key or region is wrong (the app log says so), or the caller speaks a language not in `phone.languages` in `taxi.config.json`. |

The spoken phrases (greetings, "one moment", goodbye), the voices and the languages are in the `phone` section of `taxi.config.json`.
