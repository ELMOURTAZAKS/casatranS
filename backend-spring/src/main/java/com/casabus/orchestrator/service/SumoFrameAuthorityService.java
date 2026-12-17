package com.casabus.orchestrator.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.stereotype.Service;

import java.time.Instant;

@Service
public class SumoFrameAuthorityService {
    private final ObjectMapper objectMapper = new ObjectMapper();
    private volatile String latestRawFrameJson;
    private volatile String latestEnvelopeJson;
    private volatile long latestSequence = -1;
    private volatile Instant updatedAt;

    public synchronized String updateFrame(String rawFrameJson) {
        if (rawFrameJson == null || rawFrameJson.isBlank()) {
            return null;
        }

        try {
            JsonNode frame = objectMapper.readTree(rawFrameJson);
            long sequence = frame.path("step").asLong(-1);
            if (!frame.isObject() || sequence < 0 || !frame.path("vehicles").isArray()) {
                return null;
            }
            if (sequence < latestSequence) {
                return null;
            }

            latestSequence = sequence;
            latestRawFrameJson = rawFrameJson;

            ObjectNode envelope = objectMapper.createObjectNode();
            envelope.put("type", "sumo_frame");
            envelope.put("sequence", sequence);
            envelope.put("receivedAt", Instant.now().toEpochMilli());
            envelope.set("payload", frame);
            latestEnvelopeJson = objectMapper.writeValueAsString(envelope);
            updatedAt = Instant.now();
            return latestEnvelopeJson;
        } catch (Exception ignored) {
            return null;
        }
    }

    public String getLatestRawFrameJson() {
        return latestRawFrameJson;
    }

    public String getLatestEnvelopeJson() {
        return latestEnvelopeJson;
    }

    public long getLatestSequence() {
        return latestSequence;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }
}
