package com.casabus.orchestrator.service;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

@Component
public class DefaultGtfsFeedInitializer implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(DefaultGtfsFeedInitializer.class);

    private final GtfsImportService gtfsImportService;
    private final Path defaultFeedPath;

    public DefaultGtfsFeedInitializer(
            GtfsImportService gtfsImportService,
            @Value("${casabus.gtfs.default-feed-path:./mdb-GTFS.zip}") String defaultFeedPath) {
        this.gtfsImportService = gtfsImportService;
        this.defaultFeedPath = Path.of(defaultFeedPath);
    }

    @Override
    public void run(ApplicationArguments args) {
        if (!Files.isRegularFile(defaultFeedPath)) {
            throw new IllegalStateException("Bundled default GTFS feed not found: " + defaultFeedPath);
        }

        try {
            var feed = gtfsImportService.importArchiveIfMissing(
                    Files.readAllBytes(defaultFeedPath), "Casablanca default GTFS");
            log.info("Default GTFS feed ready: feedId={}, sha256={}, status={}",
                    feed.getFeedId(), feed.getSha256(), feed.getStatus());
        } catch (IOException ex) {
            throw new IllegalStateException("Failed to read bundled default GTFS feed: " + defaultFeedPath, ex);
        }
    }
}