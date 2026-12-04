/**
 * Convert Firestore Timestamp and JavaScript Date values into serializable ISO
 * strings without allowing one malformed legacy field to break the whole report.
 */
export function serializeMatchReportValue(value: any): any {
  if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }

  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }

  if (Array.isArray(value)) {
    return value.map(serializeMatchReportValue);
  }

  if (typeof value?.toDate === 'function') {
    try {
      const date = value.toDate();
      return date instanceof Date && Number.isFinite(date.getTime())
        ? date.toISOString()
        : null;
    } catch {
      return null;
    }
  }

  if (typeof value === 'object') {
    const output: Record<string, any> = {};
    for (const [key, child] of Object.entries(value)) {
      output[key] = serializeMatchReportValue(child);
    }
    return output;
  }

  return value;
}
