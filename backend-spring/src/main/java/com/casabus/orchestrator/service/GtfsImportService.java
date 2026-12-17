package com.casabus.orchestrator.service;

import com.casabus.orchestrator.domain.GtfsFeedEntity;
import com.casabus.orchestrator.domain.GtfsRouteAuditEntity;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.casabus.orchestrator.repository.jpa.GtfsFeedRepository;
import com.casabus.orchestrator.repository.jpa.GtfsRouteAuditRepository;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

@Service
public class GtfsImportService {

    private static final double MAX_STOP_LATERAL_ERROR_M = 250.0;

    private final GtfsFeedRepository feedRepository;
    private final GtfsRouteAuditRepository routeAuditRepository;
    private final ObjectMapper objectMapper;

    public GtfsImportService(
            GtfsFeedRepository feedRepository,
            GtfsRouteAuditRepository routeAuditRepository,
            ObjectMapper objectMapper) {
        this.feedRepository = feedRepository;
        this.routeAuditRepository = routeAuditRepository;
        this.objectMapper = objectMapper;
    }

    @Transactional
    public GtfsFeedEntity importArchiveIfMissing(byte[] archive, String sourceName) {
        if (archive == null || archive.length == 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "GTFS archive is empty");
        }
        return feedRepository.findFirstBySha256(sha256(archive))
                .orElseGet(() -> importArchive(archive, sourceName));
    }

    @Transactional
    public GtfsFeedEntity importArchive(byte[] archive, String sourceName) {
        if (archive == null || archive.length == 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "GTFS archive is empty");
        }

        try {
            Map<String, List<Map<String, String>>> files = readRequiredCsvFiles(archive);
            List<Map<String, String>> routes = files.get("routes.txt");
            List<Map<String, String>> trips = files.get("trips.txt");
            List<Map<String, String>> stopTimes = files.get("stop_times.txt");
            List<Map<String, String>> stops = files.get("stops.txt");
            List<Map<String, String>> shapes = files.get("shapes.txt");

            GtfsFeedEntity feed = new GtfsFeedEntity();
            feed.setSourceName(sourceName == null || sourceName.isBlank()
                    ? "Uploaded GTFS feed"
                    : sourceName.trim());
            feed.setSha256(sha256(archive));
            feed.setStatus("DRAFT");
            feed.setRouteCount(routes.size());
            feed.setTripCount(trips.size());
            feed.setStopCount(stops.size());
            feed.setImportedAt(Instant.now());

            Map<String, Map<String, String>> stopLookup = new HashMap<>();
            for (Map<String, String> stop : stops) {
                stopLookup.put(text(stop, "stop_id"), stop);
            }

            Map<String, List<Map<String, String>>> tripsByRoute = new HashMap<>();
            for (Map<String, String> trip : trips) {
                tripsByRoute.computeIfAbsent(text(trip, "route_id"), ignored -> new ArrayList<>())
                        .add(trip);
            }

            Map<String, List<Map<String, String>>> stopTimesByTrip = new HashMap<>();
            for (Map<String, String> stopTime : stopTimes) {
                stopTimesByTrip.computeIfAbsent(text(stopTime, "trip_id"), ignored -> new ArrayList<>())
                        .add(stopTime);
            }

            Map<String, List<ShapePoint>> shapesById = new HashMap<>();
            for (Map<String, String> shape : shapes) {
                String shapeId = text(shape, "shape_id");
                if (shapeId.isBlank()) continue;
                double lat = parseDouble(text(shape, "shape_pt_lat"));
                double lng = parseDouble(text(shape, "shape_pt_lon"));
                int sequence = parseInt(text(shape, "shape_pt_sequence"));
                if (Double.isNaN(lat) || Double.isNaN(lng)) continue;
                shapesById.computeIfAbsent(shapeId, ignored -> new ArrayList<>())
                        .add(new ShapePoint(sequence, lat, lng));
            }
            for (List<ShapePoint> points : shapesById.values()) {
                points.sort(Comparator.comparingInt(point -> point.sequence));
            }

            feed = feedRepository.save(feed);

            int passing = 0;
            int rejected = 0;
            List<Map<String, Object>> routeReports = new ArrayList<>();

            for (Map<String, String> route : routes) {
                String routeId = text(route, "route_id");
                String shortName = text(route, "route_short_name");
                String longName = text(route, "route_long_name");
                List<Map<String, String>> routeTrips = tripsByRoute.getOrDefault(routeId, List.of());

                List<String> reasons = new ArrayList<>();
                int usableTripCount = 0;
                int malformedTripCount = 0;
                int maxStopCount = 0;
                int shapePointCount = 0;
                double maxLateralError = 0.0;
                Set<String> shapeIds = new TreeSet<>();

                for (Map<String, String> trip : routeTrips) {
                    String tripId = text(trip, "trip_id");
                    List<Map<String, String>> tripStops = new ArrayList<>(
                            stopTimesByTrip.getOrDefault(tripId, List.of()));
                    tripStops.sort(Comparator.comparingInt(row -> parseInt(text(row, "stop_sequence"))));
                    maxStopCount = Math.max(maxStopCount, tripStops.size());

                    if (tripStops.size() < 4) {
                        malformedTripCount++;
                        continue;
                    }

                    boolean valid = true;
                    Integer previousSequence = null;
                    Integer previousDeparture = null;
                    for (Map<String, String> tripStop : tripStops) {
                        int sequence = parseInt(text(tripStop, "stop_sequence"));
                        if (previousSequence != null && sequence < previousSequence) {
                            valid = false;
                            break;
                        }
                        previousSequence = sequence;

                        Integer departure = parseGtfsTime(text(tripStop, "departure_time"));
                        Integer arrival = parseGtfsTime(text(tripStop, "arrival_time"));
                        if (departure == null && arrival == null) {
                            valid = false;
                            break;
                        }
                        int pointTime = departure != null ? departure : arrival;
                        if (previousDeparture != null && pointTime < previousDeparture) {
                            valid = false;
                            break;
                        }
                        previousDeparture = departure != null ? departure : arrival;

                        String stopId = text(tripStop, "stop_id");
                        if (!stopLookup.containsKey(stopId)) {
                            valid = false;
                            break;
                        }
                    }

                    if (!valid) {
                        malformedTripCount++;
                        continue;
                    }

                    boolean uniqueStops = tripStops.stream()
                            .map(row -> text(row, "stop_id"))
                            .distinct().count() == tripStops.size();
                    if (!uniqueStops) {
                        malformedTripCount++;
                        continue;
                    }

                    String shapeId = text(trip, "shape_id");
                    if (shapeId.isBlank()) {
                        malformedTripCount++;
                        continue;
                    }
                    shapeIds.add(shapeId);
                    List<ShapePoint> shapePoints = shapesById.get(shapeId);
                    if (shapePoints == null || shapePoints.size() < 2) {
                        malformedTripCount++;
                        continue;
                    }
                    shapePointCount = Math.max(shapePointCount, shapePoints.size());

                    double tripMaxError = 0.0;
                    for (Map<String, String> tripStop : tripStops) {
                        Map<String, String> stop = stopLookup.get(text(tripStop, "stop_id"));
                        double lat = parseDouble(text(stop, "stop_lat"));
                        double lng = parseDouble(text(stop, "stop_lon"));
                        if (Double.isNaN(lat) || Double.isNaN(lng)) {
                            valid = false;
                            break;
                        }
                        tripMaxError = Math.max(tripMaxError, lateralErrorMeters(shapePoints, lat, lng));
                    }
                    if (!valid) {
                        malformedTripCount++;
                        continue;
                    }
                    maxLateralError = Math.max(maxLateralError, tripMaxError);
                    usableTripCount++;
                }

                if (maxStopCount < 4) reasons.add("MAX_STOP_COUNT_BELOW_4");
                if (usableTripCount < 2) reasons.add("FEWER_THAN_2_USABLE_TRIPS");
                if (shapeIds.isEmpty()) reasons.add("NO_USABLE_SHAPE");
                if (shapePointCount < 2) reasons.add("SHAPE_HAS_TOO_FEW_POINTS");
                if (maxLateralError > MAX_STOP_LATERAL_ERROR_M) {
                    reasons.add("STOP_LATERAL_ERROR_OVER_250M");
                }

                String status = reasons.isEmpty() ? "PASS" : "REJECT";
                if (status.equals("PASS")) passing++; else rejected++;

                GtfsRouteAuditEntity audit = new GtfsRouteAuditEntity();
                audit.setFeed(feed);
                audit.setRouteId(routeId);
                audit.setShortName(shortName.isBlank() ? routeId : shortName);
                audit.setLongName(longName.isBlank() ? routeId : longName);
                audit.setStatus(status);
                audit.setTripCount(routeTrips.size());
                audit.setUsableTripCount(usableTripCount);
                audit.setMaxStopCount(maxStopCount);
                audit.setShapePointCount(shapePointCount);
                audit.setMaxLateralErrorM(maxLateralError == 0.0 ? null : round(maxLateralError));
                audit.setRejectionReasons(reasons.isEmpty() ? null : String.join(",", reasons));
                routeAuditRepository.save(audit);

                Map<String, Object> report = new LinkedHashMap<>();
                report.put("routeId", routeId);
                report.put("shortName", shortName);
                report.put("longName", longName);
                report.put("status", status);
                report.put("tripCount", routeTrips.size());
                report.put("usableTripCount", usableTripCount);
                report.put("malformedTripCount", malformedTripCount);
                report.put("maxStopCount", maxStopCount);
                report.put("shapeIds", shapeIds);
                report.put("shapePointCount", shapePointCount);
                report.put("maxLateralErrorM", round(maxLateralError));
                report.put("rejectionReasons", reasons);
                routeReports.add(report);
            }

            Map<String, Object> feedReport = new LinkedHashMap<>();
            feedReport.put("source", "ALSA_GTFS_ARCHIVE");
            feedReport.put("routeCount", routes.size());
            feedReport.put("tripCount", trips.size());
            feedReport.put("stopCount", stops.size());
            feedReport.put("passingRouteCount", passing);
            feedReport.put("rejectedRouteCount", rejected);
            feedReport.put("routes", routeReports);
            feed.setStatus(passing > 0 ? "VALIDATED" : "VALIDATED_NO_ACTIVE_ROUTES");
            feed.setReportJson(writeJson(feedReport));
            return feedRepository.save(feed);
        } catch (ResponseStatusException ex) {
            throw ex;
        } catch (Exception ex) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "Failed to import GTFS archive: " + ex.getMessage(), ex);
        }
    }

    public List<GtfsFeedEntity> listFeeds() {
        return feedRepository.findAll();
    }

    public GtfsFeedEntity getFeed(String feedId) {
        return feedRepository.findById(feedId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "GTFS feed not found"));
    }

    public List<GtfsRouteAuditEntity> listRoutes(String feedId) {
        getFeed(feedId);
        return routeAuditRepository.findByFeed_FeedIdOrderByShortNameAsc(feedId);
    }

    @Transactional
    public GtfsRouteAuditEntity activateRoute(String feedId, String routeId) {
        GtfsFeedEntity feed = getFeed(feedId);
        GtfsRouteAuditEntity audit = routeAuditRepository
                .findByFeed_FeedIdAndRouteId(feedId, routeId)
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND, "GTFS route not found"));
        if (!"PASS".equals(audit.getStatus())) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "Route rejected by GTFS validation: " + audit.getRejectionReasons());
        }
        audit.setStatus("ACTIVE");
        feed.setStatus("ACTIVE");
        feedRepository.save(feed);
        return routeAuditRepository.save(audit);
    }

    private Map<String, List<Map<String, String>>> readRequiredCsvFiles(byte[] archive) throws IOException {
        Map<String, List<Map<String, String>>> files = new HashMap<>();
        try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(archive), StandardCharsets.UTF_8)) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                if (entry.isDirectory()) continue;
                String name = entry.getName();
                int slash = name.lastIndexOf('/');
                String base = slash >= 0 ? name.substring(slash + 1) : name;
                if (base.equals("routes.txt") || base.equals("trips.txt") || base.equals("stop_times.txt")
                        || base.equals("stops.txt") || base.equals("shapes.txt")) {
                    files.put(base, parseCsv(new ByteArrayInputStream(zip.readAllBytes())));
                }
            }
        }

        for (String required : List.of("routes.txt", "trips.txt", "stop_times.txt", "stops.txt", "shapes.txt")) {
            if (!files.containsKey(required)) {
                throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                        "GTFS archive missing required file: " + required);
            }
        }
        return files;
    }

    private List<Map<String, String>> parseCsv(java.io.InputStream input) throws IOException {
        List<Map<String, String>> rows = new ArrayList<>();
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8))) {
            String headerLine = reader.readLine();
            if (headerLine == null) return rows;
            String[] headers = parseCsvLine(headerLine);
            String line;
            while ((line = reader.readLine()) != null) {
                if (line.trim().isEmpty()) continue;
                String[] values = parseCsvLine(line);
                Map<String, String> row = new LinkedHashMap<>();
                for (int i = 0; i < headers.length; i++) {
                    row.put(headers[i].trim(), i < values.length ? values[i].trim() : "");
                }
                rows.add(row);
            }
        }
        return rows;
    }

    private String[] parseCsvLine(String line) {
        List<String> values = new ArrayList<>();
        StringBuilder value = new StringBuilder();
        boolean quoted = false;
        for (int i = 0; i < line.length(); i++) {
            char ch = line.charAt(i);
            if (ch == '"') {
                if (quoted && i + 1 < line.length() && line.charAt(i + 1) == '"') {
                    value.append('"');
                    i++;
                } else {
                    quoted = !quoted;
                }
            } else if (ch == ',' && !quoted) {
                values.add(value.toString());
                value.setLength(0);
            } else {
                value.append(ch);
            }
        }
        values.add(value.toString());
        return values.toArray(String[]::new);
    }

    private String text(Map<String, String> row, String key) {
        String value = row.get(key);
        return value == null ? "" : value;
    }

    private int parseInt(String value) {
        try { return Integer.parseInt(value); } catch (Exception ex) { return 0; }
    }

    private double parseDouble(String value) {
        try { return Double.parseDouble(value); } catch (Exception ex) { return Double.NaN; }
    }

    private Integer parseGtfsTime(String value) {
        if (value == null || value.isBlank()) return null;
        String[] parts = value.trim().split(":");
        if (parts.length != 3) return null;
        try {
            int hours = Integer.parseInt(parts[0]);
            int minutes = Integer.parseInt(parts[1]);
            int seconds = Integer.parseInt(parts[2]);
            return hours * 3600 + minutes * 60 + seconds;
        } catch (Exception ex) {
            return null;
        }
    }

    private double lateralErrorMeters(List<ShapePoint> shape, double lat, double lng) {
        if (shape.size() < 2) return Double.MAX_VALUE;
        double best = Double.MAX_VALUE;
        for (int i = 1; i < shape.size(); i++) {
            ShapePoint a = shape.get(i - 1);
            ShapePoint b = shape.get(i);
            double projectionLat = a.lat;
            double projectionLng = a.lng;
            double abLat = b.lat - a.lat;
            double abLng = b.lng - a.lng;
            double lenSquared = abLat * abLat + abLng * abLng;
            if (lenSquared > 1e-12) {
                double t = ((lat - a.lat) * abLat + (lng - a.lng) * abLng) / lenSquared;
                t = Math.max(0.0, Math.min(1.0, t));
                projectionLat = a.lat + t * abLat;
                projectionLng = a.lng + t * abLng;
            }
            best = Math.min(best, haversineMeters(lat, lng, projectionLat, projectionLng));
        }
        return best;
    }

    private double haversineMeters(double lat1, double lng1, double lat2, double lng2) {
        double earthRadius = 6371000.0;
        double dLat = Math.toRadians(lat2 - lat1);
        double dLng = Math.toRadians(lng2 - lng1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
                + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
                * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    private double round(double value) {
        return Math.round(value * 100.0) / 100.0;
    }

    private String sha256(byte[] bytes) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            StringBuilder hex = new StringBuilder();
            for (byte value : digest.digest(bytes)) {
                hex.append(String.format("%02x", value));
            }
            return hex.toString();
        } catch (Exception ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    private String writeJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Failed to serialize GTFS report", ex);
        }
    }

    private record ShapePoint(int sequence, double lat, double lng) {}
}
