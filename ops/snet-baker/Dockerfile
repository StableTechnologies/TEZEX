FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS pool
WORKDIR /src
COPY pool.go pool_test.go ./
RUN CGO_ENABLED=0 go test pool.go pool_test.go && \
    CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /snet-pool pool.go

FROM tezos/tezos-bare:octez-v26.1@sha256:6b97f506373f6eff898b6af72e491d7b3028935feb9cd8f608984d9c544ddb5d
USER root
COPY --from=pool /snet-pool /usr/local/bin/snet-pool
COPY --chmod=644 pool.sh /usr/local/lib/snet-pool.sh
COPY --chmod=755 start.sh /usr/local/bin/start-snet
COPY --chmod=644 supervise.sh /usr/local/lib/snet-supervise.sh
ENTRYPOINT ["/usr/local/bin/start-snet"]
CMD []
