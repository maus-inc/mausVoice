import { invoke } from "@tauri-apps/api/core";
import { BaseRepo } from "./base.repo";

/** Rectangle the native maximize overlay covers, in logical pixels. */
export type MaximizeHitRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export abstract class BaseWindowChromeRepo extends BaseRepo {
  abstract setMaximizeHitRect(rect: MaximizeHitRect | null): Promise<void>;
}

export class LocalWindowChromeRepo extends BaseWindowChromeRepo {
  setMaximizeHitRect(rect: MaximizeHitRect | null): Promise<void> {
    return invoke<void>("window_chrome_set_maximize_hit_rect", { rect });
  }
}
