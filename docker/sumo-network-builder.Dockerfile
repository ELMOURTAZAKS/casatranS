FROM python:3.11-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends sumo sumo-tools osmium-tool \
    && rm -rf /var/lib/apt/lists/*

COPY scripts/build_casablanca_sumo.py /app/build_casablanca_sumo.py
COPY sumo/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir pandas pyproj rtree \
    && pip install --no-cache-dir -r /app/requirements.txt

ENV SUMO_HOME=/usr/share/sumo
ENV PYTHONPATH=/usr/share/sumo/tools
WORKDIR /app

ENTRYPOINT ["python3", "-u", "/app/build_casablanca_sumo.py"]
