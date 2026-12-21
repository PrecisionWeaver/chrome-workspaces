import type { ControlToHelper } from '../../../shared/protocol/protocol';

type RequestType = ControlToHelper['type'];
type RequestOf<T extends RequestType> = Extract<ControlToHelper, { type: T }>;
type RequestGuard<T extends RequestType> = (message: ControlToHelper) => message is RequestOf<T>;

/** Tells whether a message is one of `types`. Each group of handlers is named once here, so its type and its check cannot differ. */
export function requestGuard<T extends RequestType>(...types: T[]): RequestGuard<T> {
  const wanted: ReadonlySet<string> = new Set(types);
  return (message): message is RequestOf<T> => wanted.has(message.type);
}

/** The messages a guard lets through. */
export type Guarded<G> = G extends RequestGuard<infer T> ? RequestOf<T> : never;
