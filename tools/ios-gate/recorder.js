// Runs before the reader in a measured bundle. It keeps the first frames of a
// launch and, between start() and stop(), the time between animation frames.
(() => {
  const gate = { boot: [], begun: performance.now() };
  const state = () => {
    const root = document.documentElement;
    const reader = document.querySelector("[data-lv-scroller=reader]");
    const shown = reader && reader.getBoundingClientRect().width > 0;
    const inView = shown && (reader.textContent || "").length > 200;
    return {
      t: Math.round(performance.now()),
      app: globalThis.__LV_BOOTED__ === true,
      shelf: !!document.querySelector('[aria-label="Sort & Filter"]'),
      reader: !!inView,
      top: inView ? Math.round(reader.scrollTop) : 0,
      height: inView ? reader.scrollHeight - reader.clientHeight : 0,
      background: getComputedStyle(document.body).backgroundColor,
      size: getComputedStyle(root).fontSize,
    };
  };
  let last = "";
  const boot = () => {
    const now = state();
    const { t, ...rest } = now;
    const key = JSON.stringify(rest);
    if (key !== last && gate.boot.length < 60) gate.boot.push(now);
    last = key;
    if (performance.now() < 9000) requestAnimationFrame(boot);
  };
  requestAnimationFrame(boot);
  let running = 0;
  let previous = 0;
  let gaps = [];
  let errors = [];
  addEventListener("error", (event) => errors.push(String(event.message).slice(0, 160)));
  addEventListener("unhandledrejection", (event) =>
    errors.push(String(event.reason).slice(0, 160)));
  gate.start = () => {
    gaps = [];
    errors = [];
    previous = 0;
    const id = ++running;
    const tick = (now) => {
      if (id !== running) return;
      if (previous) gaps.push(Math.round((now - previous) * 10) / 10);
      previous = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return true;
  };
  gate.stop = () => {
    running++;
    return { gaps, errors };
  };
  globalThis.__gate = gate;
})();
