FROM python:3.11-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY ml_service/requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r requirements.txt

COPY ml_service /app/ml_service

EXPOSE 8000

CMD ["uvicorn", "ml_service.app:app", "--host", "0.0.0.0", "--port", "8000"]
