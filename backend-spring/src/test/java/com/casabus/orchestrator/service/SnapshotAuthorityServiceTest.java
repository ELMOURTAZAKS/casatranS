package com.casabus.orchestrator.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

class SnapshotAuthorityServiceTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    @Test
    void storesValidSnapshotForRestAndWebSocket() throws Exception {
        JsonNode snapshot = objectMapper.readTree("""
                {
                  "config": {},
                  "kpis": {},
                  "buses": [],
                  "routes": []
                }
                """);
        SnapshotAuthorityService authority = new SnapshotAuthorityService();

        authority.updateSnapshot("{\"type\":\"snapshot\"}", snapshot.toString(), snapshot);

        assertTrue(authority.hasSnapshot());
        assertEquals(snapshot.toString(), authority.getLatestRawSnapshotJson());
        assertEquals("{\"type\":\"snapshot\"}", authority.getLatestEnvelopePayload());
    }

    @Test
    void rejectsSnapshotMissingRequiredSections() throws Exception {
        JsonNode snapshot = objectMapper.readTree("{\"config\":{},\"kpis\":{}}");
        SnapshotAuthorityService authority = new SnapshotAuthorityService();

        assertThrows(
                IllegalArgumentException.class,
                () -> authority.updateSnapshot("{\"type\":\"snapshot\"}", snapshot.toString(), snapshot));
    }
}
