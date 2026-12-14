import { isHomeBinHookCommand } from "../core/spawn.js";
import type { PlatformId } from "../core/types.js";
import type { HookMergeDescriptor } from "./base.js";

export interface HookGroup {
  matcher?: string;
  hooks: { type: string; command?: string }[];
}

/** Settings hosts group commands, HTTP callbacks and other hooks under a matcher. */
export function nestedHookDescriptor(
  host: PlatformId,
  acceptsMatcher: (event: string) => boolean,
  events?: ReadonlyMap<string, string>,
): HookMergeDescriptor<HookGroup> {
  return {
    ...(events && {
      mapEvent: (event: string) => events.get(event),
      unmappedWarnDetail: (event: string) => `no ${host} hook equivalent for ${event}`,
    }),
    renderEntry: (event, matcher, command) => ({
      ...(matcher && acceptsMatcher(event) ? { matcher } : {}),
      hooks: [{ type: "command", command }],
    }),
    entryOwnsCommand: (entry, command) =>
      entry?.hooks?.length === 1 && entry.hooks[0]?.command === command,
    ownsEntryForRemove: () => () => false,
    stripInner: ctx => entry => {
      if (!Array.isArray(entry?.hooks)) return { next: entry, removed: 0 };
      const hooks = entry.hooks.filter(h =>
        typeof h?.command !== "string" ||
        !h.command.includes(` hook ${host} `) ||
        !isHomeBinHookCommand(h.command, ctx.homeBinPath, ctx.connector.id),
      );
      const removed = entry.hooks.length - hooks.length;
      return { next: removed && !hooks.length ? null : { ...entry, hooks }, removed };
    },
    skipDetail: event => `hooks.${event} already registered`,
    removeDetail: (event, removed) => `hooks.${event} (${removed})`,
    absentDetail: "no hooks section present",
    noMatchDetail: "no matching hook entries",
  };
}
