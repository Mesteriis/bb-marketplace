# vsftpd 3.0.3 (Debian bookworm) for the FTP/FTPS stand of task 12 (S30). The base is the local debian:12 by its full digest.
FROM debian@sha256:268fb24c39bca92d326dd83ea3abebe4a3f7751c804ffef23bb6d857dd343ff8
RUN apt-get update && apt-get install -y --no-install-recommends vsftpd openssl ca-certificates && rm -rf /var/lib/apt/lists/* && mkdir -p /var/run/vsftpd/empty
COPY entry.sh /entry.sh
RUN chmod +x /entry.sh
ENTRYPOINT ["/entry.sh"]
