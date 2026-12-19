# Multi-arch Dockerfile for aws/aws-emulator RPM release (x86_64 / arm64)
FROM public.ecr.aws/amazonlinux/amazonlinux:2023

ARG TARGETARCH
ARG AWS_EMULATOR_VERSION=1.0.1325
ARG AWS_EMULATOR_SHA256=""

ENV EMULATOR_TELEMETRY=off \
    EMULATOR_LISTENER_PORT_RANGE=10000-10020

RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) RPM_ARCH="x86_64" ;; \
      arm64) RPM_ARCH="aarch64" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    if [ -z "${AWS_EMULATOR_VERSION}" ] || [ "${AWS_EMULATOR_VERSION}" = "latest" ]; then \
      echo "ERROR: AWS_EMULATOR_VERSION must be an explicit pinned version (not empty or 'latest')." >&2; \
      exit 1; \
    fi; \
    case "${AWS_EMULATOR_VERSION}" in \
      *[!A-Za-z0-9._-]*) echo "ERROR: AWS_EMULATOR_VERSION contains invalid characters." >&2; exit 1 ;; \
    esac; \
    if [ -z "${AWS_EMULATOR_SHA256}" ]; then \
      echo "ERROR: AWS_EMULATOR_SHA256 is required for fail-closed RPM verification." >&2; \
      exit 1; \
    fi; \
    if ! printf '%s' "${AWS_EMULATOR_SHA256}" | grep -Eq '^[0-9a-fA-F]{64}$'; then \
      echo "ERROR: AWS_EMULATOR_SHA256 must be a 64-character hex SHA-256 digest." >&2; \
      exit 1; \
    fi; \
    dnf install -y --setopt=install_weak_deps=False curl ca-certificates; \
    RPM_URL="https://github.com/aws/aws-emulator/releases/download/v${AWS_EMULATOR_VERSION}/aws-emulator-${RPM_ARCH}.rpm"; \
    curl -fsSL -o /tmp/aws-emulator.rpm "${RPM_URL}"; \
    printf '%s  /tmp/aws-emulator.rpm\n' "${AWS_EMULATOR_SHA256}" | sha256sum -c -; \
    dnf install -y /tmp/aws-emulator.rpm; \
    rm -f /tmp/aws-emulator.rpm; \
    dnf clean all

EXPOSE 9297 10000-10020

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=5 \
  CMD curl -kfsS https://127.0.0.1:9297/__admin/health || exit 1

ENTRYPOINT ["aws-emulator"]
CMD ["--port", "9297", "--host", "127.0.0.1"]
