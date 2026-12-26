import { skipSourceLedCorrections } from "./correctionMemory.mjs";

/**
 * @template {{ id: string }} Correction
 * @template Options
 * @param {{
 *   read: () => Promise<{corrections: Correction[], digestUserEdited?: boolean}>,
 *   create: (id: string, options: Options) => Promise<Correction>,
 *   append: (correction: Correction) => Promise<Correction>,
 *   updateDigest: (correction: Correction, options: Options) => Promise<void>,
 * }} storage
 */
export function createCorrectionQueue({ read, create, append, updateDigest }) {
  let queue = Promise.resolve();
  /** @param {Options & {id?: string}} options */
  return (options) => {
    const id = options.id ?? crypto.randomUUID();
    const result = queue.then(async () => {
      const { corrections } = await read();
      const existing = corrections.find((correction) => correction.id === id);
      if (existing) return { correction: existing };

      const correction = await append(await create(id, options));
      try {
        await updateDigest(correction, options);
        return { correction };
      } catch (error) {
        return { correction, digestError: error instanceof Error ? error.message : String(error) };
      }
    });
    queue = result.then(() => undefined, () => undefined);
    return result;
  };
}

/**
 * @typedef {{id: string, rule: string, request: string, draft: string, rewrite: string,
 * voiceId: string, format: import("./types").WritingFormat}} ConfirmedPreference
 */

/**
 * @param {{
 *   read: () => Promise<{corrections: import("./types").Correction[]}>,
 *   append: (correction: import("./types").Correction) => Promise<import("./types").Correction>,
 * }} storage
 */
export function createConfirmedPreferenceSaver(storage) {
  const save = skipSourceLedCorrections(createCorrectionQueue({
    ...storage,
    async create(id, { rule, request, draft, rewrite, format }) {
      return { id, createdAt: Date.now(), request: request.trim(), draft, rewrite, note: "",
        lessons: [rule], voiceId: "self", format };
    },
    async updateDigest() {},
  }));
  /** @param {ConfirmedPreference} options */
  return async (options) => {
    if (options.voiceId !== "self") throw new Error("Only personal voice edits can be remembered.");
    const rule = options.rule.trim();
    if (!rule) throw new Error("Enter a preference before remembering it.");
    return save({ ...options, rule });
  };
}
