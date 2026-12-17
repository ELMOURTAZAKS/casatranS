# Implementation Plan: CP-SAT Dispatch Optimizer UI & Modal

## Overview
Add a dedicated "Run CP-SAT Optimizer" control panel in the Analytics & Dispatch view that calls Spring Boot (`POST /api/dispatch/optimize`), invokes FastAPI's Google OR-Tools CP-SAT solver, and displays the recommended holding durations and objective value in an interactive modal.

## Proposed Changes

### 1. Create `CpSatOptimizerModal.tsx`
- **Location**: `/src/components/CpSatOptimizerModal.tsx`
- **Purpose**: Displays corridor selection, solver status (OR-Tools CP-SAT vs Heuristic Fallback), solver execution time in milliseconds, and per-bus recommended holding durations with an "Apply Holdings" batch action.

### 2. Update Analytics View / Control Panel
- **Location**: `/src/components/AnalyticsView.tsx`
- **Purpose**: Add an "Optimize Corridor Holdings (CP-SAT)" action button that triggers the CP-SAT optimization request and opens the modal.

### 3. Verification
- Compile applet and verify clean TypeScript build.
