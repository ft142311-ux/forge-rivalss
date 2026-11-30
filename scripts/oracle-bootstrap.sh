#!/usr/bin/env bash
set -Eeuo pipefail
if [[ \${EUID} -ne 0 ]]; then
  echo "Run with sudo: sudo bash scripts/oracle-bootstrap.sh" >&2
  exit 1
fi
if ! grep -qi 'ubuntu' /etc/os-release; then
  echo "This bootstrap supports Ubuntu only. No changes were made." >&2
  exit 1
fi
export DEBIAN_FRONTEND=noninteractive
apt-get update
apt-get install -y ca-certificates curl git ufw
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu \${VERSION_CODENAME} stable" > /etc/apt/sources.list.d/docker.list
  apt-get update
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable
echo "Docker is installed. Only SSH, HTTP and HTTPS are opened in UFW."
echo "Do not open Firebase Emulator ports or expose the Docker API."
echo "Next: clone the private Beta branch, configure .env.oracle and .secrets/firebase-admin.json, then run scripts/oracle-deploy.sh."
