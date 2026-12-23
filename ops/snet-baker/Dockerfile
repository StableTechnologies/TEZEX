FROM tezos/tezos-bare:octez-v26.1@sha256:6b97f506373f6eff898b6af72e491d7b3028935feb9cd8f608984d9c544ddb5d
USER root
COPY --chmod=755 start.sh /usr/local/bin/start-snet
COPY --chmod=644 supervise.sh /usr/local/lib/snet-supervise.sh
ENTRYPOINT ["/usr/local/bin/start-snet"]
CMD []
