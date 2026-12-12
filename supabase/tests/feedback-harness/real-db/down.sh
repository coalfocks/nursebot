#!/bin/bash
docker rm -f pgg-rest pgg-db >/dev/null 2>&1 || true
docker network rm pggnet >/dev/null 2>&1 || true
rm -f /tmp/pgg-jwt-secret
echo down
