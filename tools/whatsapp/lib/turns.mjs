// Chrome's turns (watcher.mjs withChrome): reads, sends, Add chat's search and pick, and the page checks run one at a
// time, in the order they asked. A send that comes while a read has another chat open waits for the read to end, then
// opens its own chat; it never types while a read opens chats. A turn that fails doesn't hold up the next one.
// test/deliver.test.mjs covers it.
export function turns() {
  let last = Promise.resolve();
  return (fn) => {
    const run = last.then(fn);
    last = run.catch(() => {});
    return run;
  };
}

/** At most n at a time, the rest in the order they asked: how many turns of Claude the chats' answers run beside each other. */
export function atMost(n) {
  let running = 0;
  const waiting = [];
  const next = () => {
    if (running >= n || !waiting.length) return;
    running++;
    waiting.shift()();
  };
  return (fn) => new Promise((resolve, reject) => {
    waiting.push(() => Promise.resolve().then(fn).then(resolve, reject).finally(() => { running--; next(); }));
    next();
  });
}
