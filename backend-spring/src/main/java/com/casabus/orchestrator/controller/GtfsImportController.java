package com.casabus.orchestrator.controller;

import com.casabus.orchestrator.domain.GtfsFeedEntity;
import com.casabus.orchestrator.domain.GtfsRouteAuditEntity;
import com.casabus.orchestrator.service.GtfsImportService;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/gtfs")
public class GtfsImportController {

    private final GtfsImportService gtfsImportService;

    public GtfsImportController(GtfsImportService gtfsImportService) {
        this.gtfsImportService = gtfsImportService;
    }

    @PostMapping(value = "import", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<Map<String, Object>> importFeed(
            @RequestParam("file") MultipartFile file,
            @RequestParam(value = "sourceName", required = false) String sourceName) throws Exception {
        GtfsFeedEntity feed = gtfsImportService.importArchive(file.getBytes(),
                sourceName == null ? file.getOriginalFilename() : sourceName);

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("ok", true);
        response.put("feedId", feed.getFeedId());
        response.put("sourceName", feed.getSourceName());
        response.put("sha256", feed.getSha256());
        response.put("status", feed.getStatus());
        response.put("routeCount", feed.getRouteCount());
        response.put("tripCount", feed.getTripCount());
        response.put("stopCount", feed.getStopCount());
        response.put("report", feed.getReportJson());
        return ResponseEntity.ok(response);
    }

    @GetMapping("/feeds")
    public List<GtfsFeedEntity> listFeeds() {
        return gtfsImportService.listFeeds();
    }

    @GetMapping("/feeds/{feedId}")
    public GtfsFeedEntity getFeed(@PathVariable String feedId) {
        return gtfsImportService.getFeed(feedId);
    }

    @GetMapping("/feeds/{feedId}/routes")
    public List<GtfsRouteAuditEntity> listRoutes(@PathVariable String feedId) {
        return gtfsImportService.listRoutes(feedId);
    }

    @PostMapping("/feeds/{feedId}/routes/{routeId}/activate")
    public GtfsRouteAuditEntity activateRoute(
            @PathVariable String feedId,
            @PathVariable String routeId) {
        return gtfsImportService.activateRoute(feedId, routeId);
    }
}
