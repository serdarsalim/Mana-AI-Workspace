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
