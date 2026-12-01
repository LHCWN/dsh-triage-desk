/**
 * Event-loop turns for tests that order concurrent work: `tick()` resolves
 * on the next turn (`setImmediate`), after the callbacks already queued;
 * `ticks(count)` waits `count` turns one after another.
 */
export const tick = () => new Promise((resolve) => setImmediate(resolve))
export const ticks = (count) => Array.from({ length: count }).reduce((wait) => wait.then(tick), Promise.resolve())
