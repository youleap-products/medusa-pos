FROM node:24-bookworm
WORKDIR /template
COPY medusa/ ./
RUN bash prepare.sh && mkdir -p /opt/pos && mv node_modules /opt/pos/ && mv pg /pg
COPY gateway/container-start.sh /runtime/start.sh
USER 1000:1000
ENTRYPOINT ["/bin/bash","/runtime/start.sh"]
