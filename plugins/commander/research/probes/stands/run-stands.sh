#!/bin/zsh
# Starts the S23 stands on 127.0.0.1. Test credentials are generated per run into $S23_CREDS (never committed).
# Usage: stands/run-stands.sh up|down   (needs Docker; run outside any sandbox that blocks the Docker socket)
set -e
D=${S23_DIR:-${TMPDIR:-/tmp}/s23}; mkdir -p $D; S23_CREDS=$D/creds.env; HERE=${0:A:h}; L=--label=commander-s23=1
case $1 in
up)
  umask 077; [ -f $S23_CREDS ] || { for n in MINIO FTP DAV SMB; do echo "${n}_PASS=$(openssl rand -hex 12)"; done > $S23_CREDS; }; . $S23_CREDS
  for n in vsftpd samba webdav; do docker build -q -t s23-$n $L $HERE/$n >/dev/null; done
  # MinIO: official images were unreachable on 2026-11-28 (quay 401, Docker Hub denied); this local image was used.
  docker run -d $L --name s23-minio -p 127.0.0.1:19000:9000 --tmpfs /data -e MINIO_ROOT_USER=s23admin -e MINIO_ROOT_PASSWORD=$MINIO_PASS quay.io/minio/minio:RELEASE.2025-09-07T16-13-09Z server /data >/dev/null
  docker create $L --name s23-garage -p 127.0.0.1:19003:3900 --tmpfs /tmp dxflrs/garage:v2.1.0 >/dev/null
  printf 'metadata_dir = "/tmp/meta"\ndata_dir = "/tmp/data"\ndb_engine = "sqlite"\nreplication_factor = 1\nrpc_bind_addr = "127.0.0.1:3901"\nrpc_public_addr = "127.0.0.1:3901"\nrpc_secret = "%s"\n[s3_api]\ns3_region = "garage"\napi_bind_addr = "0.0.0.0:3900"\n[admin]\napi_bind_addr = "127.0.0.1:3903"\nadmin_token = "%s"\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 16)" > $D/garage.toml
  docker cp $D/garage.toml s23-garage:/etc/garage.toml; docker start s23-garage >/dev/null; sleep 3
  ID=$(docker exec s23-garage /garage status 2>/dev/null | awk '/127.0.0.1:3901/{print $1; exit}')
  docker exec s23-garage /garage layout assign -z dc1 -c 1G $ID >/dev/null; docker exec s23-garage /garage layout apply --version 1 >/dev/null; sleep 2
  docker exec s23-garage /garage bucket create s23b >/dev/null
  docker exec s23-garage /garage key create s23key | grep -E "Key ID|Secret key" | sed 's/  */ /g' > $D/garage-key.txt
  docker exec s23-garage /garage bucket allow --read --write --owner s23b --key s23key >/dev/null
  docker run -d $L --restart unless-stopped --name s23-ftp-explicit -p 127.0.0.1:19021:21 -p 127.0.0.1:19100-19110:19100-19110 -e FTP_PASS=$FTP_PASS -e PASV_MIN=19100 -e PASV_MAX=19110 s23-vsftpd >/dev/null
  docker run -d $L --restart unless-stopped --name s23-ftp-implicit -p 127.0.0.1:19990:990 -p 127.0.0.1:19120-19130:19120-19130 -e FTP_PASS=$FTP_PASS -e FTP_MODE=implicit -e CTRL_PORT=990 -e PASV_MIN=19120 -e PASV_MAX=19130 s23-vsftpd >/dev/null
  docker run -d $L --name s23-ftp-foreign -p 127.0.0.1:19023:21 -p 127.0.0.1:19160-19170:19160-19170 -e FTP_PASS=$FTP_PASS -e FTP_MODE=plain -e PASV_ADDR=203.0.113.9 -e PASV_MIN=19160 -e PASV_MAX=19170 s23-vsftpd >/dev/null
  docker run -d $L --name s23-webdav -p 127.0.0.1:19080:80 -p 127.0.0.1:19443:8443 -e DAV_PASS=$DAV_PASS s23-webdav >/dev/null
  docker run -d $L --name s23-samba -p 127.0.0.1:19445:445 -e SMB_PASS=$SMB_PASS s23-samba >/dev/null
  docker run -d $L --name s23-samba-nosign -p 127.0.0.1:19447:445 -e SMB_PASS=$SMB_PASS -e SMB_SIGNING=disabled s23-samba >/dev/null
  docker run -d $L --name s23-samba-smb21 -p 127.0.0.1:19449:445 -e SMB_PASS=$SMB_PASS -e SMB_MAX=SMB2_10 -e SMB_SIGNING=disabled -e SMB_ENCRYPT=off s23-samba >/dev/null
  sleep 4
  P=$D/pins.json; printf '{"explicit":"%s","implicit":"%s","webdav":"%s"}' \
    "$(docker exec s23-ftp-explicit cat /tmp/fingerprint | sed 's/.*=//;s/://g' | tr A-F a-f)" "$(docker exec s23-ftp-implicit cat /tmp/fingerprint | sed 's/.*=//;s/://g' | tr A-F a-f)" "$(docker exec s23-webdav cat /tmp/fingerprint | sed 's/.*=//;s/://g' | tr A-F a-f)" > $P
  docker exec s23-ftp-explicit cat /etc/ssl/s23.pem > $D/explicit.pem
  docker ps --filter label=commander-s23=1 --format '{{.Names}} {{.Status}}' ;;
down)
  docker rm -f -v $(docker ps -aq --filter label=commander-s23=1) 2>/dev/null || true
  docker rmi s23-vsftpd s23-samba s23-webdav dxflrs/garage:v2.1.0 2>/dev/null || true  # the MinIO image is not removed
  rm -rf $D ;;
esac
