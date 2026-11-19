#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu 24.04 server, as root:
#   scp -r deploy root@IP:/root/ && ssh root@IP 'bash /root/deploy/server-setup.sh'
# Installs Docker, opens only SSH/HTTP/HTTPS, adds swap and security updates, and prepares
# /opt/gympin with the site address (https://<ip>.sslip.io until there is a domain) and secrets.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run as root" >&2; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)

apt-get update
DEBIAN_FRONTEND=noninteractive apt-get -y upgrade
DEBIAN_FRONTEND=noninteractive apt-get -y install ca-certificates curl openssl ufw unattended-upgrades

if ! command -v docker >/dev/null; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" >/etc/apt/sources.list.d/docker.list
  apt-get update
  DEBIAN_FRONTEND=noninteractive apt-get -y install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
# Cap container logs (10 MB x 3 each).
echo '{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }' >/etc/docker/daemon.json
systemctl restart docker

ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >>/etc/fstab
  echo 'vm.swappiness=10' >/etc/sysctl.d/99-swappiness.conf && sysctl -p /etc/sysctl.d/99-swappiness.conf
fi
dpkg-reconfigure -f noninteractive unattended-upgrades

# --- /opt/gympin ---
install -d /opt/gympin/incoming
install -m 644 "$here/docker-compose.yml" "$here/Caddyfile" /opt/gympin/
install -m 755 "$here/deploy.sh" /opt/gympin/
cd /opt/gympin

ip=$(ip -4 route get 1.1.1.1 | awk '{for (i=1;i<=NF;i++) if ($i=="src") print $(i+1)}')
[ -f .env ] || { echo "SITE_DOMAIN=${ip//./-}.sslip.io" >.env; chmod 600 .env; }
domain=$(sed -n 's/^SITE_DOMAIN=//p' .env)

if [ ! -f api.env ]; then
  sed -e "s#https://staging.example.com#https://$domain#g" \
      -e "s#^MEDIA_SIGNING_SECRET=.*#MEDIA_SIGNING_SECRET=$(openssl rand -hex 32)#" \
      -e "s#^MEMBER_CARD_SECRET=.*#MEMBER_CARD_SECRET=$(openssl rand -hex 32)#" \
      "$here/api.env.example" >api.env
  chmod 600 api.env
fi
[ -f web.env ] || install -m 600 "$here/web.env.example" web.env

cat <<NEXT

Server ready. The site will be https://$domain
Now fill in the database URL and bucket keys:   nano /opt/gympin/api.env
NEXT
