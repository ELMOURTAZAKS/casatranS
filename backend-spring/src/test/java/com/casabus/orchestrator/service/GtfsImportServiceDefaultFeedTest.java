package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.GtfsFeedEntity;
import com.casabus.orchestrator.repository.jpa.GtfsFeedRepository;
import com.casabus.orchestrator.repository.jpa.GtfsRouteAuditRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertSame;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class GtfsImportServiceDefaultFeedTest {

    @Test
    void doesNotImportBundledFeedAgainWhenItsHashExists() throws Exception {
        byte[] archive = "gtfs-archive".getBytes();
        String sha256 = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(archive));
        GtfsFeedRepository feedRepository = mock(GtfsFeedRepository.class);
        GtfsRouteAuditRepository routeAuditRepository = mock(GtfsRouteAuditRepository.class);
        GtfsFeedEntity existingFeed = new GtfsFeedEntity();
        when(feedRepository.findFirstBySha256(sha256)).thenReturn(Optional.of(existingFeed));

        GtfsImportService service = new GtfsImportService(
                feedRepository, routeAuditRepository, new ObjectMapper());

        assertSame(existingFeed, service.importArchiveIfMissing(archive, "Casablanca default GTFS"));

        verify(feedRepository).findFirstBySha256(sha256);
        verifyNoInteractions(routeAuditRepository);
    }
}