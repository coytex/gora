# Disposable Debian host for the installer integration test (real sshd, real apt, real useradd). Docker and systemd
# are NOT available inside a container, so tiny shims stand in for `docker`, `systemctl` and `systemd-detect-virt`:
# everything else the installer does on the host is real. See run-real.sh.
ARG BASE=debian:12
FROM ${BASE}
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends openssh-server sudo curl ca-certificates python3 iproute2 procps util-linux passwd \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd /run/systemd/system /var/lib/shim
COPY shims/ /usr/local/bin/
COPY entrypoint.sh /entrypoint.sh
RUN chmod 0755 /entrypoint.sh /usr/local/bin/*
EXPOSE 2222
ENTRYPOINT ["/entrypoint.sh"]
