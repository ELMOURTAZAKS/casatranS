package com.casabus.orchestrator.service;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import com.casabus.orchestrator.domain.GtfsFeedEntity;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class DefaultGtfsFeedInitializerTest {

    @TempDir
    Path tempDir;

    @Test
    void loadsBundledFeedThroughCanonicalImporter() throws Exception {
        byte[] archive = "gtfs-archive".getBytes();
        Path feedPath = tempDir.resolve("mdb-GTFS.zip");
        Files.write(feedPath, archive);
        GtfsImportService importer = mock(GtfsImportService.class);
        GtfsFeedEntity feed = new GtfsFeedEntity();
        feed.setSha256("feed-hash");
        feed.setStatus("VALIDATED");
        when(importer.importArchiveIfMissing(archive, "Casablanca default GTFS")).thenReturn(feed);

        new DefaultGtfsFeedInitializer(importer, feedPath.toString()).run(null);

        verify(importer).importArchiveIfMissing(archive, "Casablanca default GTFS");
    }

    @Test
    void failsClearlyWhenBundledFeedIsMissing() {
        GtfsImportService importer = mock(GtfsImportService.class);
        Path missingFeedPath = tempDir.resolve("missing.zip");

        org.junit.jupiter.api.Assertions.assertThrows(IllegalStateException.class,
                () -> new DefaultGtfsFeedInitializer(importer, missingFeedPath.toString()).run(null));
    }
}