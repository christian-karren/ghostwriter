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
