const themeKey = "status-theme";
const barSelector = "button[data-status-day]";

function enableTheme(doc: Document) {
  const toggle = doc.querySelector<HTMLButtonElement>("#status-theme-toggle");
  const browser = doc.defaultView;
  if (!toggle || !browser) return;
  const root = doc.documentElement;
  const system = browser.matchMedia("(prefers-color-scheme: dark)");
  const label = () => {
    const dark = root.dataset.statusTheme === "dark" || (root.dataset.statusTheme == null && system.matches);
    const action = (dark ? toggle.dataset.themeLightLabel : toggle.dataset.themeDarkLabel) ?? "";
    toggle.dataset.themeNext = dark ? "light" : "dark";
    toggle.setAttribute("aria-label", action);
    toggle.title = action;
    return dark;
  };
  try {
    const saved = browser.localStorage.getItem(themeKey);
    if (saved === "dark" || saved === "light") root.dataset.statusTheme = saved;
  } catch { /* The switch still works when storage is unavailable. */ }
  label();
  toggle.hidden = false;
  system.addEventListener("change", label);
  toggle.addEventListener("click", () => {
    const next = label() ? "light" : "dark";
    root.dataset.statusTheme = next;
    label();
    try { browser.localStorage.setItem(themeKey, next); } catch { /* The page keeps the selected theme. */ }
  });
}

function enableCopy(doc: Document) {
  for (const button of doc.querySelectorAll<HTMLButtonElement>("[data-copy-target]")) {
    const target = button.dataset.copyTarget;
    const example = target ? doc.getElementById(target) : null;
    const status = target ? doc.getElementById(`${target}-feedback`) : null;
    if (!example || !status) continue;
    button.hidden = false;
    button.addEventListener("click", async () => {
      status.textContent = "";
      try {
        const clipboard = doc.defaultView?.navigator.clipboard;
        if (!clipboard) throw new Error("Clipboard unavailable");
        await clipboard.writeText(example.textContent ?? "");
        status.textContent = button.dataset.copied ?? "";
      } catch {
        status.textContent = button.dataset.copyError ?? "";
      }
    });
  }
}

function closestBar(target: EventTarget | null): HTMLButtonElement | null {
  return target instanceof Element ? target.closest<HTMLButtonElement>(barSelector) : null;
}

function elementPanel(target: EventTarget | null): HTMLDivElement | null {
  return target instanceof Element ? target.closest<HTMLDivElement>(".day-popover") : null;
}

function positionPopover(panel: HTMLDivElement, bar: HTMLButtonElement, browser: Window) {
  const rect = bar.getBoundingClientRect();
  const pageMargin = Number.parseFloat(browser.getComputedStyle(panel.ownerDocument.documentElement).fontSize) || 16;
  const panelWidth = Math.min(18 * pageMargin, browser.innerWidth - 2 * pageMargin);
  const top = rect.bottom + 4;
  const below = browser.innerHeight - top - 16;
  const above = rect.top - 20;
  const placeBelow = below >= 220 || below >= above;
  const left = Math.max(pageMargin, Math.min(rect.left + rect.width / 2 - panelWidth / 2, browser.innerWidth - panelWidth - pageMargin));
  panel.style.setProperty("--popover-left", `${left}px`);
  panel.style.setProperty("--popover-top", placeBelow ? `${top}px` : "auto");
  panel.style.setProperty("--popover-bottom", placeBelow ? "auto" : `${browser.innerHeight - rect.top + 4}px`);
  panel.style.setProperty("--popover-room", `${Math.max(80, placeBelow ? below : above)}px`);
}

function installChartKeyboard(doc: Document) {
  for (const chart of doc.querySelectorAll<HTMLElement>("[data-status-bars]")) {
    const days = [...chart.querySelectorAll<HTMLButtonElement>(barSelector)];
    days.slice(1).forEach((day) => { day.tabIndex = -1; });
    chart.addEventListener("keydown", (event) => {
      const bar = closestBar(event.target);
      if (!bar || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
      const index = days.indexOf(bar);
      const columns = doc.defaultView?.getComputedStyle(chart).gridTemplateColumns.split(" ").length ?? 1;
      let next = index;
      switch (event.key) {
        case "Home": next = 0; break;
        case "End": next = days.length - 1; break;
        case "ArrowLeft": next = index - 1; break;
        case "ArrowRight": next = index + 1; break;
        case "ArrowUp": next = index - columns; break;
        case "ArrowDown": next = index + columns; break;
      }
      event.preventDefault();
      days[Math.min(days.length - 1, Math.max(0, next))]?.focus();
    });
    chart.addEventListener("focusin", (event) => {
      const bar = closestBar(event.target);
      if (!bar) return;
      const previous = chart.querySelector<HTMLButtonElement>(`${barSelector}[tabindex="0"]`) ?? days[0];
      if (previous && previous !== bar) previous.tabIndex = -1;
      bar.tabIndex = 0;
    });
  }
}

function enablePopovers(doc: Document) {
  const browser = doc.defaultView;
  if (!browser || !doc.querySelector(barSelector)) return;
  installChartKeyboard(doc);
  let current: { panel: HTMLDivElement; bar: HTMLButtonElement } | undefined;
  let dismissTimer: number | undefined;
  const panelFor = (bar: HTMLButtonElement) => doc.getElementById(bar.getAttribute("aria-controls") ?? "") as HTMLDivElement | null;
  const isOpen = (panel: HTMLDivElement) => typeof panel.showPopover === "function" ? panel.matches(":popover-open") : panel.dataset.open === "true";
  const close = (panel: HTMLDivElement) => {
    if (!isOpen(panel)) return;
    if (typeof panel.hidePopover === "function") panel.hidePopover();
    else delete panel.dataset.open;
    if (current?.panel === panel) current = undefined;
  };
  const open = (bar: HTMLButtonElement) => {
    const panel = panelFor(bar);
    if (!panel || isOpen(panel)) return;
    if (current) close(current.panel);
    positionPopover(panel, bar, browser);
    if (typeof panel.showPopover === "function") (panel.showPopover as (options: { source: HTMLElement }) => void)({ source: bar });
    else panel.dataset.open = "true";
    current = { panel, bar };
  };
  const cancelDismissal = () => browser.clearTimeout(dismissTimer);
  const scheduleDismissal = (panel: HTMLDivElement) => {
    cancelDismissal();
    dismissTimer = browser.setTimeout(() => close(panel), 180);
  };

  doc.addEventListener("beforetoggle", (event) => {
    const panel = elementPanel(event.target);
    const previous = panel?.previousElementSibling;
    const bar = closestBar(previous ?? null);
    if (!panel || !bar || (event as ToggleEvent).newState !== "open") return;
    positionPopover(panel, bar, browser);
    current = { panel, bar };
  }, true);
  doc.addEventListener("toggle", (event) => {
    const panel = elementPanel(event.target);
    if (panel && !isOpen(panel) && current?.panel === panel) current = undefined;
  }, true);
  doc.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse") return;
    if (elementPanel(event.target)) cancelDismissal();
    const bar = closestBar(event.target);
    if (bar) { cancelDismissal(); open(bar); }
  });
  doc.addEventListener("pointerout", (event) => {
    if (event.pointerType !== "mouse" || !current) return;
    const from = closestBar(event.target) === current.bar || elementPanel(event.target) === current.panel;
    const target = event.relatedTarget;
    if (from && target instanceof Node && !current.bar.contains(target) && !current.panel.contains(target)) {
      if (!current.panel.contains(doc.activeElement) && !(current.bar === doc.activeElement && current.bar.matches(":focus-visible"))) scheduleDismissal(current.panel);
    }
  });
  doc.addEventListener("focusin", (event) => {
    const bar = closestBar(event.target);
    if (bar?.matches(":focus-visible")) { cancelDismissal(); open(bar); }
    if (elementPanel(event.target)) cancelDismissal();
  });
  doc.addEventListener("focusout", (event) => {
    if (!current) return;
    const from = closestBar(event.target) === current.bar || elementPanel(event.target) === current.panel;
    const target = event.relatedTarget;
    if (from && target instanceof Node && !current.bar.contains(target) && !current.panel.contains(target)) scheduleDismissal(current.panel);
  });
  doc.addEventListener("click", (event) => {
    const bar = closestBar(event.target);
    const panel = bar && panelFor(bar);
    if (!bar || !panel || typeof panel.showPopover === "function") return;
    if (isOpen(panel)) close(panel); else open(bar);
  });
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && current && typeof current.panel.hidePopover !== "function") {
      const { panel, bar } = current;
      bar.focus();
      close(panel);
    }
  });
  const followPosition = () => { if (current && isOpen(current.panel)) positionPopover(current.panel, current.bar, browser); };
  browser.addEventListener("resize", followPosition);
  browser.addEventListener("scroll", followPosition, { passive: true });
}

export function enhancePublicStatus(doc: Document) {
  enableTheme(doc);
  enableCopy(doc);
  enablePopovers(doc);
  for (const group of doc.querySelectorAll<HTMLDetailsElement>('details[data-collapse-on-client="true"]')) group.open = false;
}
