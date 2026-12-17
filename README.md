# Casabus Transit Studio

## Run with Docker Compose

**Prerequisites:** Docker Engine with the Compose plugin.

From the project root, start the services:

```sh
docker compose up --build -d
```

Open the frontend at <http://localhost:3000>. Check service status with `docker compose ps` and follow logs with `docker compose logs -f`.

The stack includes the React/Vite frontend served by Nginx, the Spring Boot orchestrator, the FastAPI/XGBoost ML service, the Node simulator worker, PostgreSQL, MongoDB, and Mosquitto. Nginx routes API and dashboard traffic to Spring Boot and simulator utility/WebSocket traffic to the simulator worker.

Google Maps is optional. To enable it, create a root `.env` file containing:

```dotenv
VITE_GOOGLE_MAPS_API_KEY=your_google_maps_api_key
```

The Vite key is embedded in the frontend build, so restrict the key to the required Maps APIs and allowed origins. Rebuild the frontend after changing it:

```sh
docker compose build frontend
docker compose up -d frontend
```

## Local Development

The root `npm run dev` command still starts the legacy Express development server. Docker Compose does not use it; the Compose frontend is a static Vite build served by Nginx. The separate Node simulator worker currently uses Express for simulator endpoints and WebSockets.
