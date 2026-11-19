#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 server (Vultr), run as root:
#   scp -r deploy root@SERVER:/root/ && ssh root@SERVER 'bash /root/deploy/server-setup.sh'
# Installs Docker, creates the `deploy` user CI logs in as, opens only SSH/HTTP/HTTPS, adds swap,
# turns on security updates, and puts the compose files in /opt/gympin.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get -y upgrade
DEBIAN_FRONTEND=noninteractive apt-get -y install ca-certificates curl ufw unattended-upgrades fail2ban

# Docker Engine + compose plugin (Docker's official packages).
if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" >/etc/apt/sources.list.d/docker.list
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
cat >/etc/docker/daemon.json <<'JSON'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }
JSON
systemctl restart docker

# The user CI deploys as. Being in the docker group is root-equivalent: guard its key.
id deploy >/dev/null 2>&1 || useradd --create-home --shell /bin/bash deploy
usermod -aG docker deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
touch /home/deploy/.ssh/authorized_keys
chown deploy:deploy /home/deploy/.ssh/authorized_keys
chmod 600 /home/deploy/.ssh/authorized_keys

# App folder: compose files from this repo, secrets in *.env (owner-only).
install -d -o deploy -g deploy /opt/gympin /opt/gympin/incoming
install -m 644 -o deploy -g deploy "$here/docker-compose.yml" "$here/Caddyfile" /opt/gympin/
install -m 755 -o deploy -g deploy "$here/deploy.sh" /opt/gympin/
for f in api.env web.env; do
  [ -f "/opt/gympin/$f" ] || install -m 600 -o deploy -g deploy "$here/$f.example" "/opt/gympin/$f"
done
[ -f /opt/gympin/.env ] || install -m 600 -o deploy -g deploy /dev/null /opt/gympin/.env

# Firewall: SSH, HTTP, HTTPS (and HTTP/3) only.
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

# 2 GB swap: headroom for a 1–2 GB server running Next.js + the API.
if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >>/etc/fstab
  sysctl -w vm.swappiness=10 && echo 'vm.swappiness=10' >/etc/sysctl.d/99-swappiness.conf
fi

# Automatic security updates; ban repeated SSH login failures.
dpkg-reconfigure -f noninteractive unattended-upgrades
systemctl enable --now fail2ban

# Keys only over SSH — but only when root already has a key, so this can't lock you out.
if [ -s /root/.ssh/authorized_keys ]; then
  cat >/etc/ssh/sshd_config.d/10-gympin.conf <<'CONF'
PasswordAuthentication no
PermitRootLogin prohibit-password
CONF
  systemctl reload ssh
else
  echo "!! /root/.ssh/authorized_keys is empty: password login left on. Add an SSH key, then re-run." >&2
fi

cat <<'NEXT'

Server ready. Next:
  1. Add CI's public key to /home/deploy/.ssh/authorized_keys
  2. Fill /opt/gympin/api.env and /opt/gympin/web.env, and put SITE_DOMAIN=... in /opt/gympin/.env
  3. Point the domain's DNS (A record) at this server, then push to deploy
NEXT
