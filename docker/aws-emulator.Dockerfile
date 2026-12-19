# Multi-arch Dockerfile for aws/aws-emulator RPM release (x86_64 / arm64)
FROM public.ecr.aws/amazonlinux/amazonlinux:2023

ARG TARGETARCH
ARG AWS_EMULATOR_VERSION=latest

ENV EMULATOR_TELEMETRY=off \
    EMULATOR_LISTENER_PORT_RANGE=10000-10020

RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) RPM_ARCH="x86_64" ;; \
      arm64) RPM_ARCH="aarch64" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    dnf install -y --setopt=install_weak_deps=False curl ca-certificates; \
    if [ "${AWS_EMULATOR_VERSION}" = "latest" ]; then \
      RPM_URL="https://github.com/aws/aws-emulator/releases/latest/download/aws-emulator-${RPM_ARCH}.rpm"; \
    else \
      RPM_URL="https://github.com/aws/aws-emulator/releases/download/v${AWS_EMULATOR_VERSION}/aws-emulator-${RPM_ARCH}.rpm"; \
    fi; \
    curl -fsSL -o /tmp/aws-emulator.rpm "${RPM_URL}"; \
    dnf install -y /tmp/aws-emulator.rpm; \
    rm -f /tmp/aws-emulator.rpm; \
    dnf clean all

EXPOSE 9297 10000-10020

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=5 \
  CMD curl -kfsS https://127.0.0.1:9297/__admin/health || exit 1

ENTRYPOINT ["aws-emulator"]
CMD ["--port", "9297", "--host", "127.0.0.1"]
