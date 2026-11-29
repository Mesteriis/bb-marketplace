FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends vsftpd openssl ca-certificates && rm -rf /var/lib/apt/lists/* && mkdir -p /var/run/vsftpd/empty
COPY entry.sh /entry.sh
RUN chmod +x /entry.sh
ENTRYPOINT ["/entry.sh"]
