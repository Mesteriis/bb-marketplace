#!/bin/sh
set -e
: "${SMB_PASS:?}" "${SMB_SIGNING:=mandatory}" "${SMB_ENCRYPT:=desired}" "${SMB_MIN:=SMB2_10}" "${SMB_MAX:=SMB3_11}"
id s23 >/dev/null 2>&1 || useradd -M -s /usr/sbin/nologin s23
mkdir -p /srv/data /srv/other && chown s23 /srv/data /srv/other
printf '%s\n%s\n' "$SMB_PASS" "$SMB_PASS" | smbpasswd -s -a s23 >/dev/null
cat > /etc/samba/smb.conf <<CONF
[global]
 workgroup = S23
 security = user
 map to guest = never
 server min protocol = $SMB_MIN
 server max protocol = $SMB_MAX
 server signing = $SMB_SIGNING
 smb encrypt = $SMB_ENCRYPT
 client ipc signing = mandatory
 ntlm auth = ntlmv2-only
 load printers = no
 printing = bsd
 printcap name = /dev/null
 disable spoolss = yes
 log level = 1
 logging = file
 server role = standalone server
[data]
 path = /srv/data
 read only = no
 valid users = s23
CONF
exec smbd --foreground --no-process-group --debug-stdout
