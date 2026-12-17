/** Non-queuing exclusive Web Locks used by workspace background work. */
export function testLocks() {
  const held = new Set<string>();
  return {
    async request<T>(
      name: string,
      options: { ifAvailable: true },
      callback: (lock: object | null) => T | Promise<T>,
    ): Promise<T> {
      if (!options.ifAvailable) throw new Error("Expected a non-queuing lock");
      if (held.has(name)) return callback(null);
      held.add(name);
      try {
        return await callback({ name });
      } finally {
        held.delete(name);
      }
    },
  };
}
