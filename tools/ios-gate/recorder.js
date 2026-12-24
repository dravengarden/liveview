// Runs before the reader in a measured bundle. It keeps the first frames of a
// launch and, between start() and stop(), the time between animation frames.
(() => {
  const gate = {
    boot: [],
    begun: performance.now(),
    // A start that waits still gets frames; a busy page or a stalled Mac does not.
    pace: { frames: 0, longest: 0, at: 0 },
  };
  const state = () => {
    const root = document.documentElement;
    const reader = document.querySelector("[data-lv-scroller=reader]");
    const shown = reader && reader.getBoundingClientRect().width > 0;
    const inView = shown && (reader.textContent || "").length > 200;
    // __LV_BOOTED__ is set right after render() is called, before React's first
    // commit. Until that commit the static splash still covers the page.
    const splash = !!document.getElementById("app-splash");
    const content = !!document.querySelector("#root *");
    return {
      t: Math.round(performance.now()),
      booted: globalThis.__LV_BOOTED__ === true,
      splash,
      app: content && !splash,
      shelf: !!document.querySelector('[aria-label="Sort & Filter"]'),
      reader: !!inView,
      top: inView ? Math.round(reader.scrollTop) : 0,
      height: inView ? reader.scrollHeight - reader.clientHeight : 0,
      background: document.body ? getComputedStyle(document.body).backgroundColor : "",
      behind: getComputedStyle(root).backgroundColor,
      size: getComputedStyle(root).fontSize,
    };
  };
  let last = "";
  let drawn = performance.now();
  const boot = () => {
    const tick = performance.now();
    gate.pace.frames++;
    if (tick - drawn > gate.pace.longest) {
      gate.pace.longest = Math.round(tick - drawn);
      gate.pace.at = Math.round(drawn);
    }
    drawn = tick;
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
  // After watch(): what the page saw of a touch, what it told the native shell,
  // and what changed around it. Times are Date.now(), the Mac's own clock.
  const name = (node) => {
    if (!(node instanceof Element)) return String(node?.nodeName || node).slice(0, 20);
    const control = node.closest("button,a,input,[role=button]") || node;
    const label = control.getAttribute("aria-label") || control.textContent || "";
    return `${control.tagName.toLowerCase()} ${label.trim().replace(/\s+/g, " ").slice(0, 24)}`;
  };
  gate.watch = () => {
    const first = !gate.events;
    gate.events = [];
    if (!first) return gate.native;
    const note = (...entry) => {
      if (gate.events.length < 500) gate.events.push([Date.now(), ...entry]);
    };
    for (const kind of ["touchstart", "touchend", "touchcancel", "pointerdown",
      "pointerup", "pointercancel", "mouseover", "mousemove", "mousedown", "mouseup", "click"]) {
      addEventListener(kind, (event) => {
        const at = event.changedTouches?.[0] || event;
        note(kind, `${Math.round(at.clientX)},${Math.round(at.clientY)} ${name(event.target)}`,
          // When the finger did it; a busy page hears of it later.
          Math.round(performance.timeOrigin + event.timeStamp));
      }, { capture: true, passive: true });
    }
    for (const kind of ["hashchange", "popstate"])
      addEventListener(kind, () => note(kind, location.hash.slice(0, 40)));
    new MutationObserver((records) => {
      const added = records.reduce((sum, r) => sum + r.addedNodes.length, 0);
      const removed = records.reduce((sum, r) => sum + r.removedNodes.length, 0);
      note("changed", `${records.length} records, +${added} -${removed}, ${name(records[0].target)}`);
    }).observe(document, { subtree: true, childList: true, attributes: true });
    let before = performance.now();
    const pace = (now) => {
      if (now - before > 40) note("frame", `${Math.round(now - before)} ms`);
      before = now;
      requestAnimationFrame(pace);
    };
    requestAnimationFrame(pace);
    gate.native = "no native shell";
    try {
      // Kept on `gate`, or WebKit may make a new object without our function.
      const shell = gate.shell = globalThis.webkit.messageHandlers.lvNativeNav;
      const post = shell.postMessage;
      shell.postMessage = (message) => {
        note("native", message.type);
        return post.call(shell, message);
      };
      gate.native = globalThis.webkit.messageHandlers.lvNativeNav.postMessage === post
        ? "messages cannot be watched"
        : "watched";
    } catch (problem) {
      gate.native = String(problem);
    }
    return gate.native;
  };
  globalThis.__gate = gate;
})();
