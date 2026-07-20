let requestCount = 0;
let errorCount = 0;
let totalLatencyMs = 0;

export function recordApiRequest(statusCode: number, latencyMs: number): void {
  requestCount += 1;
  if (statusCode >= 400) errorCount += 1;
  totalLatencyMs += Math.max(0, latencyMs);
}

export function apiMetricSnapshot() {
  return {
    requestCount,
    errorCount,
    averageLatencyMs: requestCount === 0 ? 0 : Math.round(totalLatencyMs / requestCount),
  };
}
