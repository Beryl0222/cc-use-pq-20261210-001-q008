export function object(value: unknown, name: string): Record<string,unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(name+" requires an object");
  }
  return value as Record<string,unknown>;
}

export function allowed(value: Record<string,unknown>, keys: string[], name: string) {
  for (const field of Object.keys(value)) {
    if (!keys.includes(field)) throw new Error(name+" does not recognize "+field);
  }
}

export function key(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(value)) {
    throw new Error(name+" must be a catalogue identifier");
  }
  return value;
}

export function count(value: unknown, name: string, min=0, max=1_000_000_000): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value<min || value>max) {
    throw new Error(name+" is outside the supported range");
  }
  return value;
}

export function label(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim() || Buffer.byteLength(value)>200 || /[\x00-\x1f\x7f]/.test(value)) {
    throw new Error(name+" requires bounded display text");
  }
  return value.normalize("NFC");
}

export function array<T>(value: unknown, name: string, low: number, high: number, map: (row:unknown)=>T): T[] {
  if (!Array.isArray(value) || value.length<low || value.length>high) {
    throw new Error(name+" has invalid cardinality");
  }
  return value.map(map);
}

export function hash(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new Error("invalid SHA-256");
  return value;
}

export function compare(a: string,b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function unique(values: string[], name: string) {
  if (new Set(values).size!==values.length) throw new Error("duplicate "+name);
}
