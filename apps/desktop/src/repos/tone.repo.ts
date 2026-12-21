import { Tone } from "@maus-inc/types";
import { invoke } from "@tauri-apps/api/core";
import type { LocalDataWriteLease } from "../utils/local-data-write-gate";
import { getLogger } from "../utils/log.utils";
import { getDefaultSystemTones } from "../utils/tone.utils";
import { LOCAL_PROFILE_TONE_PREFIX } from "../utils/local-style/local-style.types";
import { BaseRepo, withLocalDataWrite } from "./base.repo";

type LocalTone = {
  id: string;
  name: string;
  promptTemplate: string;
  createdAt: number;
  sortOrder: number;
  category?: string | null;
  outputLength?: string | null;
  exampleInputOutput?: string | null;
};

const fromLocalTone = (tone: LocalTone): Tone => ({
  id: tone.id,
  name: tone.name,
  promptTemplate: tone.promptTemplate,
  isSystem: false,
  createdAt: tone.createdAt,
  sortOrder: tone.sortOrder,
  category: tone.category ?? undefined,
  outputLength: tone.outputLength ?? undefined,
  exampleInputOutput: tone.exampleInputOutput ?? undefined,
});

const toLocalTone = (tone: Tone): LocalTone => ({
  id: tone.id,
  name: tone.name,
  promptTemplate: tone.promptTemplate,
  createdAt: tone.createdAt,
  sortOrder: tone.sortOrder,
  category: tone.category ?? null,
  outputLength: tone.outputLength ?? null,
  exampleInputOutput: tone.exampleInputOutput ?? null,
});

const getSystemToneById = (id: string): Tone | undefined =>
  getDefaultSystemTones().find((tone) => tone.id === id);

const mergeSystemTones = (userTones: Tone[]): Tone[] => {
  const systemTones = getDefaultSystemTones();
  // The local: prefix is reserved for synthesized local profile tones. A user
  // tone that claims it would shadow the profile and route a take the person
  // styled on device to a provider.
  const allowed = userTones.filter((tone) => {
    if (!tone.id.startsWith(LOCAL_PROFILE_TONE_PREFIX)) return true;
    getLogger().warning(
      `Ignoring user style ${tone.id}: the ${LOCAL_PROFILE_TONE_PREFIX} prefix is reserved for local profiles`,
    );
    return false;
  });
  const combined = [...systemTones, ...allowed];
  return combined.sort((left, right) => left.sortOrder - right.sortOrder);
};

export abstract class BaseToneRepo extends BaseRepo {
  protected abstract listTonesInternal(): Promise<Tone[]>;
  protected abstract getToneInternal(id: string): Promise<Tone | null>;
  protected abstract upsertToneInternal(
    tone: Tone,
    lease?: LocalDataWriteLease,
  ): Promise<Tone>;
  protected abstract deleteToneInternal(
    id: string,
    lease?: LocalDataWriteLease,
  ): Promise<void>;

  /**
   * Every style, plus whether the user-defined read actually succeeded.
   *
   * A failed read falls back to the built-in styles so the picker still works,
   * but the result is then incomplete: a style missing from it was not proved
   * gone, and callers that clear assignments on a missing style need to know.
   */
  // Called through getToneRepo(): BaseToneRepo in actions/tone.actions.ts.
  // fallow-ignore-next-line unused-class-member
  async listTonesWithStatus(): Promise<{
    tones: Tone[];
    userTonesComplete: boolean;
  }> {
    // The remote tone-overrides fetch (a mausVoice Cloud feature) was removed
    // in 0.1.6: built-in and user-defined styles are used as-is.
    try {
      const userTones = await this.listTonesInternal();
      return { tones: mergeSystemTones(userTones), userTonesComplete: true };
    } catch (error) {
      getLogger().warning(
        `Failed to load user-defined styles, falling back to built-in styles: ${error}`,
      );
      return { tones: mergeSystemTones([]), userTonesComplete: false };
    }
  }

  // Called through getToneRepo(): BaseToneRepo in actions/tone.actions.ts.
  // fallow-ignore-next-line unused-class-member
  async upsertTone(tone: Tone, lease?: LocalDataWriteLease): Promise<Tone> {
    if (tone.isSystem) {
      throw new Error("System tones cannot be modified.");
    }
    if (tone.id.startsWith(LOCAL_PROFILE_TONE_PREFIX)) {
      throw new Error("The local: prefix is reserved for local profiles.");
    }
    return this.upsertToneInternal(tone, lease);
  }

  // Called through getToneRepo(): BaseToneRepo in actions/tone.actions.ts.
  // fallow-ignore-next-line unused-class-member
  async deleteTone(id: string, lease?: LocalDataWriteLease): Promise<void> {
    if (getSystemToneById(id)) {
      throw new Error("System tones cannot be deleted.");
    }
    return this.deleteToneInternal(id, lease);
  }
}

export class LocalToneRepo extends BaseToneRepo {
  protected async listTonesInternal(): Promise<Tone[]> {
    const tones = await invoke<LocalTone[]>("tone_list");
    return tones.map(fromLocalTone);
  }

  protected async getToneInternal(id: string): Promise<Tone | null> {
    const tone = await invoke<LocalTone | null>("tone_get", { id });
    return tone ? fromLocalTone(tone) : null;
  }

  protected upsertToneInternal(
    tone: Tone,
    lease?: LocalDataWriteLease,
  ): Promise<Tone> {
    return withLocalDataWrite(async () => {
      const upserted = await invoke<LocalTone>("tone_upsert", {
        tone: toLocalTone(tone),
      });
      return fromLocalTone(upserted);
    }, lease);
  }

  protected deleteToneInternal(
    id: string,
    lease?: LocalDataWriteLease,
  ): Promise<void> {
    return withLocalDataWrite(() => invoke<void>("tone_delete", { id }), lease);
  }
}
