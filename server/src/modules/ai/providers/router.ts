import { ProviderError, type InterpretationProvider, type ProviderRequest, type ProviderResult } from './types.ts';

export interface RoutedProviderOptions {
  small: InterpretationProvider;
  large: InterpretationProvider;
  /** Reports a fall back to the other model (never user text). */
  onFallback?: (info: { from: string; to: string; kind: string }) => void;
}

/**
 * A provider that is really two: simple tasks go to the small, fast model and demanding ones to the large model. When the chosen one fails
 * (outage, rate limit, timeout of its share, unusable output) the other one is tried within the same deadline, so a single model's bad
 * moment does not end the request. Only the caller's own deadline (the abort signal) and a disabled provider stop it.
 */
export function createRoutedProvider(options: RoutedProviderOptions): InterpretationProvider {
  const { small, large } = options;
  return {
    available: small.available || large.available,
    name: `router(${small.name}|${large.name})`,
    async interpret(request: ProviderRequest, { signal }): Promise<ProviderResult> {
      const first = request.tier === 'large' ? large : small;
      const second = first === large ? small : large;
      try {
        return await first.interpret(request, { signal });
      } catch (error) {
        if (signal.aborted || !(error instanceof ProviderError) || error.kind === 'disabled' || error.kind === 'rejected' || !second.available) throw error;
        options.onFallback?.({ from: first.name, to: second.name, kind: error.kind });
        return second.interpret(request, { signal });
      }
    },
  };
}
