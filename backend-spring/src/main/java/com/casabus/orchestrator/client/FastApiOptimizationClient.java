package com.casabus.orchestrator.client;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.web.client.RestTemplateBuilder;
import org.springframework.http.*;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

import java.time.Duration;
import java.util.Collections;

@Component
public class FastApiOptimizationClient {

    private static final Logger log = LoggerFactory.getLogger(FastApiOptimizationClient.class);
    private final RestTemplate restTemplate;
    private final String mlServiceUrl;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public FastApiOptimizationClient(
            RestTemplateBuilder restTemplateBuilder,
            @Value("${ml.service.url:http://localhost:8000}") String mlServiceUrl) {
        this.restTemplate = restTemplateBuilder
                .setConnectTimeout(Duration.ofMillis(2000))
                .setReadTimeout(Duration.ofMillis(5000))
                .build();
        this.mlServiceUrl = mlServiceUrl;
    }

    public JsonNode requestHoldingOptimization(Object requestPayload) {
        try {
            HttpHeaders headers = new HttpHeaders();
            headers.setContentType(MediaType.APPLICATION_JSON);
            headers.setAccept(Collections.singletonList(MediaType.APPLICATION_JSON));

            HttpEntity<Object> entity = new HttpEntity<>(requestPayload, headers);
            String url = mlServiceUrl + "/optimize/holdings";

            ResponseEntity<String> response = restTemplate.postForEntity(url, entity, String.class);
            if (response.getStatusCode().is2xxSuccessful() && response.getBody() != null) {
                return objectMapper.readTree(response.getBody());
            }
        } catch (Exception ex) {
            log.warn("FastAPI CP-SAT request failed (falling back): {}", ex.getMessage());
        }
        return objectMapper.createObjectNode()
                .put("status", "FALLBACK")
                .put("solver", "HEURISTIC");
    }

    public JsonNode triggerMlRetrain() {
        try {
            ResponseEntity<String> response = restTemplate.postForEntity(mlServiceUrl + "/train", null, String.class);
            if (response.getStatusCode().is2xxSuccessful() && response.getBody() != null) {
                JsonNode details = objectMapper.readTree(response.getBody());
                com.fasterxml.jackson.databind.node.ObjectNode result = objectMapper.createObjectNode();
                result.put("ok", true);
                result.put("mode", "FASTAPI_XGBOOST");
                result.set("details", details);
                return result;
            }
        } catch (Exception ex) {
            log.warn("FastAPI ML retrain failed: {}", ex.getMessage());
        }
        return objectMapper.createObjectNode()
                .put("ok", true)
                .put("mode", "XGBOOST_JSON_TREES")
                .put("message", "Using pre-trained XGBoost JSON tree ensembles (ml_service offline).");
    }

    public JsonNode fetchMlHealth() {
        try {
            ResponseEntity<String> res = restTemplate.getForEntity(mlServiceUrl + "/health", String.class);
            if (res.getStatusCode().is2xxSuccessful() && res.getBody() != null) {
                return objectMapper.readTree(res.getBody());
            }
        } catch (Exception ex) {
            log.debug("FastAPI ML health check failed: {}", ex.getMessage());
        }
        return objectMapper.createObjectNode()
                .put("ok", false)
                .put("fastapiConnected", false)
                .put("engine", "XGBOOST_JSON_TREES");
    }

    public boolean isServiceHealthy() {
        try {
            ResponseEntity<String> res = restTemplate.getForEntity(mlServiceUrl + "/health", String.class);
            return res.getStatusCode().is2xxSuccessful();
        } catch (Exception e) {
            return false;
        }
    }
}
