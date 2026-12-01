// Tracing hook. OpenTelemetry is not bundled (it would add several dependencies); install a Tracer here to export
// spans, e.g. an adapter over @opentelemetry/api's tracer.startActiveSpan. Without one, spans cost nothing.

export type SpanAttributes = Record<string, string | number | boolean | undefined>;

export interface Tracer {
  startSpan(name: string, attributes: SpanAttributes): { end(error?: unknown): void };
}

let tracer: Tracer | null = null;

export function setTracer(next: Tracer | null): void {
  tracer = next;
}

export async function withSpan<T>(name: string, attributes: SpanAttributes, work: () => Promise<T>): Promise<T> {
  if (!tracer) return work();
  const span = tracer.startSpan(name, attributes);
  try {
    const result = await work();
    span.end();
    return result;
  } catch (error) {
    span.end(error);
    throw error;
  }
}
