#!/bin/bash
set -e
echo "root:${ROOT_PASSWORD:?}" | chpasswd
useradd -m -s /bin/bash deploy
echo "deploy:${USER_PASSWORD:?}" | chpasswd
echo "deploy ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/deploy && chmod 0440 /etc/sudoers.d/deploy
mkdir -p /root/.ssh && chmod 700 /root/.ssh
[ -n "${HARNESS_PUBKEY:-}" ] && echo "$HARNESS_PUBKEY" > /root/.ssh/authorized_keys && chmod 600 /root/.ssh/authorized_keys
ssh-keygen -A >/dev/null
# The distribution sshd_config already has the Include line for sshd_config.d; only login rules are forced here.
sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin yes/; s/^#\?PasswordAuthentication.*/PasswordAuthentication yes/' /etc/ssh/sshd_config
exec /usr/sbin/sshd -D -e -p 2222 -o PidFile=/run/sshd.pid
