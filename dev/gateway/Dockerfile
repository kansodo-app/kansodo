FROM python:3.15.3-slim-trixie@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a

RUN apt-get update \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /tls

COPY dev/gateway/requirements.txt ./
RUN pip install --no-cache-dir --no-compile --require-hashes -r requirements.txt

COPY dev/gateway/generate.py ./

CMD ["python", "/tls/generate.py"]
