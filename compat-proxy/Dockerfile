FROM caddy:2.11.8-alpine

ENV PORT=8080
EXPOSE 8080
COPY Caddyfile /etc/caddy/Caddyfile
COPY start.sh /usr/local/bin/start-compat-proxy
RUN sed -i 's/\r$//' /usr/local/bin/start-compat-proxy

ENTRYPOINT ["/bin/sh", "/usr/local/bin/start-compat-proxy"]
