# Multi-stage Dockerfile for Spring Boot Orchestrator
FROM maven:3.9-eclipse-temurin-17-alpine AS builder

WORKDIR /build

COPY backend-spring/pom.xml .
RUN mvn dependency:go-offline -B || true

COPY backend-spring/src ./src
COPY backend-spring/java-sources.tar.gz.txt ./java-sources.tar.gz.txt
RUN if [ -z "$(find src -name '*.java' 2>/dev/null)" ]; then \
      tr -d '\r\n' < java-sources.tar.gz.txt | base64 -d | tar -xz -C .; \
    fi && rm -f java-sources.tar.gz.txt

RUN mvn clean package -DskipTests

FROM eclipse-temurin:17-jre-alpine

WORKDIR /app

COPY --from=builder /build/target/*.jar app.jar
COPY mdb-GTFS.zip /app/data/mdb-GTFS.zip

ENV CASABUS_GTFS_DEFAULT_FEED_PATH=/app/data/mdb-GTFS.zip

EXPOSE 8080

ENTRYPOINT ["java", "-jar", "app.jar"]
