#!/usr/bin/env bash
# Installs Asterisk (the phone exchange) inside Ubuntu on the laptop and loads the
# Dunyo Taxi config. Run it from the project folder in Windows:  npm run laptop:asterisk
set -euo pipefail
cd "$(dirname "$0")/../.."

if [ ! -f deploy/asterisk/generated/pjsip.conf ]; then
  echo "No generated config. Run: npm run asterisk-config"
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
echo "--- installing Asterisk (a few minutes the first time)"
apt-get update -q
apt-get install -y -q asterisk asterisk-modules
apt-get install -y -q asterisk-core-sounds-en-gsm || echo "(English test sounds not installed; the self-test call will be silent)"

[ -d /etc/asterisk.backup ] || cp -r /etc/asterisk /etc/asterisk.backup
cp deploy/asterisk/generated/*.conf /etc/asterisk/
systemctl enable asterisk >/dev/null 2>&1 || true
service asterisk restart
sleep 4

echo "--- checks"
ok=true
asterisk -rx "module show like audiosocket" | grep -q app_audiosocket.so || { echo "MISSING: app_audiosocket (call audio to the AI)"; ok=false; }
asterisk -rx "module show like func_curl" | grep -q func_curl.so || { echo "MISSING: func_curl (incoming calls)"; ok=false; }
asterisk -rx "manager show users" | grep -q . || { echo "MISSING: AMI user (outgoing calls)"; ok=false; }
if $ok; then echo "Asterisk is ready."; else echo "Asterisk needs the missing modules above; see deploy/PHONE-SETUP.md step 3."; fi
