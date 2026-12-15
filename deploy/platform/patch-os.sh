#!/bin/sh
# Build-time OS security updates. No application data or runtime secrets are mounted.
set -eu
if [ -s /usr/local/share/ca-certificates/corporate.crt ]; then
  if [ -r /etc/ssl/certs/ca-certificates.crt ]; then
    cat /etc/ssl/certs/ca-certificates.crt > /tmp/finesa-build-ca.pem
  else
    : > /tmp/finesa-build-ca.pem
  fi
  cat /usr/local/share/ca-certificates/corporate.crt >> /tmp/finesa-build-ca.pem
  export SSL_CERT_FILE=/tmp/finesa-build-ca.pem
fi
if command -v apk >/dev/null 2>&1; then
  if command -v update-ca-certificates >/dev/null 2>&1 && [ -s /usr/local/share/ca-certificates/corporate.crt ]; then
    update-ca-certificates
  fi
  apk upgrade --no-cache
elif command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get upgrade -y
  rm -rf /var/lib/apt/lists/*
else
  echo 'Unsupported base image package manager; review the image before deploying.' >&2
  exit 1
fi
rm -f /tmp/finesa-build-ca.pem
