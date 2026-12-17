package com.casabus.orchestrator.websocket;

import com.casabus.orchestrator.service.SimulationCommandService;
import com.casabus.orchestrator.service.SnapshotAuthorityService;
import com.casabus.orchestrator.service.SumoFrameAuthorityService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.io.IOException;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

@Component
public class TransitDashboardWebSocketHandler extends TextWebSocketHandler {

    private static final Logger log = LoggerFactory.getLogger(TransitDashboardWebSocketHandler.class);
    private final List<WebSocketSession> sessions = new CopyOnWriteArrayList<>();
    private final SimulationCommandService commandService;
    private final SnapshotAuthorityService snapshotAuthority;
    private final SumoFrameAuthorityService sumoFrameAuthority;

    public TransitDashboardWebSocketHandler(
            SimulationCommandService commandService,
            SnapshotAuthorityService snapshotAuthority,
            SumoFrameAuthorityService sumoFrameAuthority) {
        this.commandService = commandService;
        this.snapshotAuthority = snapshotAuthority;
        this.sumoFrameAuthority = sumoFrameAuthority;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        sessions.add(session);
        log.debug("React dashboard client connected to Spring Boot WebSocket: {}", session.getId());
        String latestEnvelopePayload = snapshotAuthority.getLatestEnvelopePayload();
        if (latestEnvelopePayload != null) {
            try {
                session.sendMessage(new TextMessage(latestEnvelopePayload));
            } catch (IOException e) {
                log.warn("Failed to send initial snapshot to session {}: {}", session.getId(), e.getMessage());
            }
        }
        String latestSumoFrame = sumoFrameAuthority.getLatestEnvelopeJson();
        if (latestSumoFrame != null) {
            try {
                session.sendMessage(new TextMessage(latestSumoFrame));
            } catch (IOException e) {
                log.warn("Failed to send initial SUMO frame to session {}: {}", session.getId(), e.getMessage());
            }
        }
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        commandService.dispatchCommandJson(message.getPayload());
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        sessions.remove(session);
        log.debug("React dashboard client disconnected: {}", session.getId());
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable exception) {
        sessions.remove(session);
        try {
            session.close(CloseStatus.SERVER_ERROR);
        } catch (IOException ignored) {
        }
    }

    public void broadcastSnapshot(String envelopePayload) {
        if (sessions.isEmpty()) return;

        TextMessage message = new TextMessage(envelopePayload);
        for (WebSocketSession session : sessions) {
            if (session.isOpen()) {
                try {
                    session.sendMessage(message);
                } catch (IOException e) {
                    log.warn("Failed to broadcast frame to session {}: {}", session.getId(), e.getMessage());
                }
            }
        }
    }

    public int getActiveSessionCount() {
        return sessions.size();
    }
}
