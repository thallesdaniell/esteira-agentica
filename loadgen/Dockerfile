# syntax=docker/dockerfile:1.7
# Imagem PRÓPRIA do loadgen (medidor externo do G9, correção 5). Separada da
# imagem do app: um commit só do app não muda o medidor. Publicada pelo workflow
# loadgen-image.yml com o rótulo esteira.loadgen.source = checksum de loadgen/
# (o mesmo de policy/data/g9.json loadgen.source_sha256) e fixada por digest no
# canônico. Mesmo padrão da imagem do app: só o binário do node, sem shell,
# usuário não root. Correção 8: o contrato de sucesso (contract.json + contract.js)
# vai na imagem; ele entra no checksum da fonte, então mudar o contrato muda o
# rótulo e o digest fixado.
FROM node:22-alpine AS node
FROM alpine:3.23
RUN apk upgrade --no-cache \
 && apk add --no-cache libstdc++ libgcc \
 && addgroup -S -g 10001 app \
 && adduser -S -D -H -u 10001 -G app app \
 && apk del --no-cache --force-broken-world busybox busybox-binsh ssl_client alpine-baselayout
COPY --from=node /usr/local/bin/node /usr/local/bin/node
ARG LOADGEN_SOURCE=unknown
LABEL esteira.loadgen.source=${LOADGEN_SOURCE}
ENV NODE_ENV=production
WORKDIR /loadgen
COPY --chown=10001:10001 loadgen.js contract.js contract.json ./
USER 10001:10001
EXPOSE 9102
ENTRYPOINT ["/usr/local/bin/node"]
CMD ["/loadgen/loadgen.js"]
