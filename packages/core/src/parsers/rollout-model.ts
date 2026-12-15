import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

export function readModel(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const model = value.trim();
  return model.length > 0 ? model : null;
}

/** Model recorded on a Codex / Every Code rollout event, if any. */
export function modelFromRolloutEvent(obj: Record<string, unknown>): string | null {
  if (obj.type === 'turn_context') {
    const payload = obj.payload as { model?: unknown } | undefined;
    return readModel(payload?.model);
  }

  if (obj.type === 'thread_settings_applied') {
    // Recent Codex rollouts omit `info.model` from token_count events but
    // record the active model here. Older rollouts can nest the settings
    // under payload, so accept both shapes.
    const settings =
      (obj.thread_settings as Record<string, unknown> | undefined) ??
      ((obj.payload as Record<string, unknown> | undefined)
        ?.thread_settings as Record<string, unknown> | undefined);
    return readModel(settings?.model);
  }

  if (obj.type === 'world_state') {
    const payload = obj.payload as Record<string, unknown> | undefined;
    const state = payload?.state as Record<string, unknown> | undefined;
    const collab = payload?.collaboration_mode as Record<string, unknown> | undefined;
    return readModel(state?.model) ?? readModel(collab?.model);
  }

  return null;
}

/**
 * Service tier recorded on a Codex / Every Code rollout event, if any.
 *
 * `thread_settings_applied` carries `thread_settings.service_tier` (`default`
 * for ordinary requests, `priority` — the app's fast mode — for the pricier
 * queue). Accept the top-level and `payload`-nested shapes, plus a bare
 * `payload.service_tier` that newer `turn_context` / `world_state` events add.
 */
export function serviceTierFromRolloutEvent(obj: Record<string, unknown>): string | null {
  const settings =
    (obj.thread_settings as Record<string, unknown> | undefined) ??
    ((obj.payload as Record<string, unknown> | undefined)
      ?.thread_settings as Record<string, unknown> | undefined);
  const fromSettings = readModel(settings?.service_tier);
  if (fromSettings) return fromSettings.toLowerCase();

  const payload = obj.payload as Record<string, unknown> | undefined;
  const state = (payload?.state as Record<string, unknown> | undefined) ?? payload;
  const direct = readModel(state?.service_tier);
  return direct ? direct.toLowerCase() : null;
}

/**
 * Model key to bill a rollout event under.
 *
 * Priority (fast) requests are priced higher and flex requests lower; the
 * pricing bundle ships those variants as `-fast` / `-flex` rows, so the tier
 * is carried in the model name. Everything else (`default`, `auto`, missing)
 * keeps the plain model. The key is used for grouping/cost only — dedup and
 * cumulative-delta bookkeeping stay on the un-suffixed model.
 */
export function billingModelForServiceTier(
  model: string,
  serviceTier: string | null | undefined,
): string {
  if (!model) return model;
  const tier = serviceTier?.trim().toLowerCase();
  const suffix = tier === 'priority' || tier === 'fast' ? '-fast' : tier === 'flex' ? '-flex' : null;
  if (!suffix || model.toLowerCase().endsWith(suffix)) return model;
  return `${model}${suffix}`;
}

export interface RolloutSettings {
  model: string | null;
  serviceTier: string | null;
}

/**
 * Scan bytes `[0, endOffset)` for the last model / tier event. Used when an
 * old incremental bookmark has an offset but no `lastModel` (or predates
 * `lastServiceTier`).
 */
export async function recoverRolloutSettingsBeforeOffset(
  filePath: string,
  endOffset: number,
): Promise<RolloutSettings> {
  const settings: RolloutSettings = { model: null, serviceTier: null };
  if (endOffset <= 0) return settings;
  const stream = createReadStream(filePath, {
    start: 0,
    end: endOffset - 1,
  });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const model = modelFromRolloutEvent(obj);
      if (model) settings.model = model;
      const serviceTier = serviceTierFromRolloutEvent(obj);
      if (serviceTier) settings.serviceTier = serviceTier;
    } catch {
      continue;
    }
  }
  return settings;
}

/** Scan bytes `[0, endOffset)` for the last model event. */
export async function recoverLastModelBeforeOffset(
  filePath: string,
  endOffset: number,
): Promise<string | null> {
  return (await recoverRolloutSettingsBeforeOffset(filePath, endOffset)).model;
}
