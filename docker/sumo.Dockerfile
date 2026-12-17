FROM python:3.11-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends sumo sumo-tools \
    && rm -rf /var/lib/apt/lists/*

ENV SUMO_HOME=/usr/share/sumo
ENV PYTHONPATH=/usr/share/sumo/tools

WORKDIR /app

COPY sumo/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY sumo/casablanca /app/sumo/casablanca
COPY sumo/traci_bridge.py /app/sumo/traci_bridge.py

EXPOSE 8081

CMD ["python3", "-u", "/app/sumo/traci_bridge.py"]