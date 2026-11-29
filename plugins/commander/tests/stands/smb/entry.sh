#!/bin/sh
set -e
: "${SMB_PASS:?}" "${SMB_SIGNING:=mandatory}" "${SMB_ENCRYPT:=desired}" "${SMB_MIN:=SMB2_10}" "${SMB_MAX:=SMB3_11}"
id stand >/dev/null 2>&1 || useradd -M -s /usr/sbin/nologin stand
mkdir -p /srv/data /srv/dfs && chown stand /srv/data /srv/dfs
printf '%s\n%s\n' "$SMB_PASS" "$SMB_PASS" | smbpasswd -s -a stand >/dev/null
# A DFS link to another server (DFS_TARGET, an address the test listens on; default a name nothing answers on): following it would need a connection there.
ln -sfn "msdfs:${DFS_TARGET:-foreign.invalid}\\share" /srv/dfs/link
cat > /etc/samba/smb.conf <<CONF
[global]
 workgroup = STAND
 security = user
 map to guest = never
 server min protocol = $SMB_MIN
 server max protocol = $SMB_MAX
 server signing = $SMB_SIGNING
 smb encrypt = $SMB_ENCRYPT
 client ipc signing = mandatory
 ntlm auth = ntlmv2-only
 host msdfs = yes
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
 valid users = stand
[dfs]
 path = /srv/dfs
 msdfs root = yes
 read only = no
 valid users = stand
CONF
exec smbd --foreground --no-process-group --debug-stdout
