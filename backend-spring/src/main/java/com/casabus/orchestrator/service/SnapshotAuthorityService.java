package com.casabus.orchestrator.service;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.stereotype.Service;

import java.time.Instant;

@Service
public class SnapshotAuthorityService {

    private volatile String latestEnvelopePayload;
    private volatile String latestRawSnapshotJson;
    private volatile Instant updatedAt;

    public synchronized void updateSnapshot(String envelopePayload, String rawSnapshotJson, JsonNode snapshotNode) {
        if (rawSnapshotJson == null || rawSnapshotJson.isBlank()) {
            return;
        }
        if (!snapshotNode.isObject() || !snapshotNode.has("config") || !snapshotNode.has("kpis")
                || !snapshotNode.has("buses") || !snapshotNode.has("routes")) {
            throw new IllegalArgumentException("Snapshot payload is missing required config, kpis, buses, or routes fields");
        }

        this.latestEnvelopePayload = envelopePayload;
        this.latestRawSnapshotJson = rawSnapshotJson;
        this.updatedAt = Instant.now();
    }

    public String getLatestEnvelopePayload() {
        return latestEnvelopePayload;
    }

    public String getLatestRawSnapshotJson() {
        return latestRawSnapshotJson;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    public boolean hasSnapshot() {
        return latestRawSnapshotJson != null && !latestRawSnapshotJson.isBlank();
    }
}
