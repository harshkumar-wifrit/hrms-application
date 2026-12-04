/* ==========================================================================
   HRMS UI prototype — shared shell + tiny behaviours.
   Everything here is prototype plumbing. In the real app:
     - NAV            → src/app/(dashboard)/layout.tsx builds the menu from
                        tenant_modules (server) + role (session)
     - guardPage()    → withTenant(handler, { module, permission }) on the
                        server; the UI states below are what the user sees
     - [data-roles]   → role-aware UI (hide actions) — ALWAYS enforced server-side too
     - charts         → shadcn Charts (Recharts) — this SVG is a stand-in
   ========================================================================== */

const ROLES = {
  super_admin: { label: "Super Admin", name: "Platform Admin", email: "admin@platform.in" },
  tenant_admin: { label: "Tenant Admin", name: "Neha Kapoor", email: "neha@acmetextiles.in" },
  hr: { label: "HR", name: "Priya Sharma", email: "priya@acmetextiles.in" },
  manager: { label: "Manager", name: "Rahul Verma", email: "rahul@acmetextiles.in" },
  employee: { label: "Employee", name: "Arjun Mehta", email: "arjun@acmetextiles.in" },
};

// Module codes match the `modules.code` column.
const MODULES = {
  core_hr: "Core HR",
  attendance: "Attendance & Leave",
  ess: "Employee Self-Service",
  reports: "Reports",
};

const TENANT_STAFF = ["tenant_admin", "hr", "manager"];
const ALL_TENANT = ["tenant_admin", "hr", "manager", "employee"];

// Menu groups. `module` = hidden when the tenant has not subscribed.
const NAV = {
  tenant: [
    { label: "Overview", items: [
      { id: "dashboard", label: "Dashboard", href: "dashboard.html", icon: "layout-dashboard", roles: TENANT_STAFF },
      { id: "ess", label: "My workspace", href: "ess.html", icon: "circle-user-round", roles: ALL_TENANT, module: "ess" },
    ]},
    { label: "Core HR", module: "core_hr", items: [
      { id: "employees", label: "Employees", href: "core-hr-employees.html", icon: "users", roles: TENANT_STAFF },
      { id: "org", label: "Departments & designations", href: "core-hr-org.html", icon: "network", roles: ["tenant_admin", "hr"] },
      { id: "import", label: "Bulk import", href: "core-hr-import.html", icon: "file-up", roles: ["tenant_admin", "hr"] },
    ]},
    { label: "Attendance & Leave", module: "attendance", items: [
      { id: "attendance", label: "Attendance", href: "attendance.html", icon: "calendar-check", roles: TENANT_STAFF },
      { id: "leave", label: "Leave", href: "leave.html", icon: "plane", roles: TENANT_STAFF, badge: "4" },
      { id: "devices", label: "Devices & mapping", href: "attendance-devices.html", icon: "fingerprint", roles: ["tenant_admin", "hr"], badge: "3", badgeTone: "warning" },
      { id: "policies", label: "Shifts & policies", href: "attendance-settings.html", icon: "clock", roles: ["tenant_admin", "hr"] },
    ]},
    { label: "Insights", module: "reports", items: [
      { id: "reports", label: "Reports", href: "reports.html", icon: "chart-column", roles: TENANT_STAFF },
    ]},
    { label: "Administration", items: [
      { id: "settings", label: "Company & users", href: "settings.html", icon: "settings", roles: ["tenant_admin"] },
    ]},
  ],
  platform: [
    { label: "Platform", items: [
      { id: "tenants", label: "Tenants", href: "admin-tenants.html", icon: "building-2", roles: ["super_admin"] },
      { id: "admin-devices", label: "Devices", href: "admin-devices.html", icon: "fingerprint", roles: ["super_admin"] },
      { id: "invoices", label: "Invoices", href: "admin-invoices.html", icon: "receipt-indian-rupee", roles: ["super_admin"] },
    ]},
  ],
};

/* ---------------- prototype state (localStorage) ---------------- */
const store = {
  get(k, d) { try { const v = localStorage.getItem("hrms-proto:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem("hrms-proto:" + k, JSON.stringify(v)); } catch {} },
};
const state = {
  role: store.get("role", "hr"),
  modules: store.get("modules", { core_hr: true, attendance: true, ess: true, reports: true }),
  theme: store.get("theme", "system"),
  view: store.get("view", "data"), // data | loading | empty | error
};

function applyTheme() {
  const dark = state.theme === "dark" || (state.theme === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
}
applyTheme();

/* ---------------- helpers ---------------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const icon = (n) => `<i data-lucide="${n}"></i>`;
const initials = (n) => n.split(" ").map((p) => p[0]).slice(0, 2).join("");
const refreshIcons = () => window.lucide && window.lucide.createIcons();

/* ---------------- shell ---------------- */
function renderShell() {
  const body = document.body;
  if (body.dataset.shell === "none") return;
  const page = $("#page");
  if (!page) return;

  const scope = body.dataset.scope || "tenant";
  const role = ROLES[state.role];
  const groups = NAV[scope]
    .filter((g) => !g.module || state.modules[g.module])
    .map((g) => ({ ...g, items: g.items.filter((i) => i.roles.includes(state.role) && (!i.module || state.modules[i.module])) }))
    .filter((g) => g.items.length);

  const navHtml = groups.map((g) => `
    <div class="sidebar-group">
      <div class="sidebar-label">${g.label}</div>
      ${g.items.map((i) => `
        <a class="nav-item" href="${i.href}" ${body.dataset.nav === i.id ? 'aria-current="page"' : ""}>
          ${icon(i.icon)}<span>${i.label}</span>
          ${i.badge ? `<span class="badge ${i.badgeTone === "warning" ? "badge-warning" : "badge-secondary"}">${i.badge}</span>` : ""}
        </a>`).join("")}
    </div>`).join("");

  const header = scope === "platform"
    ? `<div class="tenant-switch"><div class="logo">${icon("shield-check")}</div><div class="grow"><div style="font-weight:600">HRMS Platform</div><div class="xs muted">Super Admin console</div></div></div>`
    : `<div class="tenant-switch" title="Tenant is resolved from the session — never from the URL">
         <div class="logo">A</div>
         <div class="grow"><div style="font-weight:600" class="truncate">Acme Textiles Pvt Ltd</div><div class="xs muted">Asia/Kolkata · 248 employees</div></div>
         ${icon("chevrons-up-down")}
       </div>`;

  const crumbs = (body.dataset.crumb || "").split("/").filter(Boolean);
  const title = body.dataset.title || document.title;

  const app = document.createElement("div");
  app.className = "app";
  app.innerHTML = `
    <aside class="sidebar" id="sidebar" aria-label="Main navigation">
      <div class="sidebar-header">${header}</div>
      <nav>${navHtml || `<div class="sidebar-group"><div class="sidebar-label">Nothing available for this role</div></div>`}</nav>
      <div class="sidebar-footer">
        ${scope === "tenant" ? `<div class="card" style="padding:.75rem;box-shadow:none" data-roles="tenant_admin">
          <div class="row small" style="font-weight:500">${icon("package")} Subscription</div>
          <p class="xs muted mt-1">${Object.values(state.modules).filter(Boolean).length} of 4 modules active · renews 31 Mar 2027</p>
        </div>` : ""}
      </div>
    </aside>
    <div class="scrim" id="scrim"></div>
    <div class="main">
      <header class="topbar">
        <button class="btn btn-ghost btn-icon menu-btn" id="menu-btn" aria-label="Open menu">${icon("menu")}</button>
        <div class="breadcrumb">
          ${crumbs.map((c) => `<span class="hide-mobile">${c}</span><span class="hide-mobile">${icon("chevron-right")}</span>`).join("")}
          <span class="current">${title}</span>
        </div>
        <div class="grow"></div>
        <div class="input-icon hide-mobile" style="width:240px">${icon("search")}<input class="input" placeholder="${scope === "platform" ? "Search tenants or SNs…" : "Search employees…"}" aria-label="Search" /></div>
        <button class="btn btn-ghost btn-icon" id="theme-btn" aria-label="Toggle theme">${icon("sun-moon")}</button>
        <div class="dropdown">
          <button class="btn btn-ghost btn-icon" data-dropdown-trigger aria-label="Notifications" style="position:relative">${icon("bell")}
            <span style="position:absolute;top:8px;right:8px;width:7px;height:7px;border-radius:50%;background:var(--destructive)"></span></button>
          <div class="dropdown-menu" style="width:320px">
            <div class="menu-label">Notifications</div>
            <div class="item">${icon("plane")}<div><div class="small">Kavya Iyer applied for 2 days casual leave</div><div class="xs muted">12 min ago</div></div></div>
            <div class="item">${icon("fingerprint")}<div><div class="small">3 unmapped device users on Gate-1</div><div class="xs muted">1 h ago</div></div></div>
            <div class="item">${icon("triangle-alert")}<div><div class="small">Reports module expires in 14 days</div><div class="xs muted">Today</div></div></div>
          </div>
        </div>
        <div class="dropdown">
          <button class="btn btn-ghost" data-dropdown-trigger style="padding:0 .25rem" aria-label="Account menu">
            <span class="avatar">${initials(role.name)}</span>
          </button>
          <div class="dropdown-menu">
            <div style="padding:.5rem"><div style="font-weight:500">${role.name}</div><div class="xs muted">${role.email}</div>
              <span class="badge badge-secondary mt-1">${role.label}</span></div>
            <hr />
            ${scope === "tenant" && state.modules.ess ? `<a class="item" href="ess.html">${icon("circle-user-round")} My profile</a>` : ""}
            <button class="item" id="theme-item">${icon("moon")} Theme: <span id="theme-label">${state.theme}</span></button>
            <hr />
            <a class="item danger" href="login.html">${icon("log-out")} Sign out</a>
          </div>
        </div>
      </header>
      <main class="content" id="content"></main>
    </div>`;

  page.remove();
  $("#content", app).appendChild(page);
  page.hidden = false;
  body.prepend(app);

  guardPage(page, scope);

  $("#menu-btn").onclick = () => { $("#sidebar").classList.add("open"); $("#scrim").classList.add("open"); };
  $("#scrim").onclick = () => { $("#sidebar").classList.remove("open"); $("#scrim").classList.remove("open"); };
  const cycle = () => {
    state.theme = { system: "light", light: "dark", dark: "system" }[state.theme];
    store.set("theme", state.theme); applyTheme();
    const l = $("#theme-label"); if (l) l.textContent = state.theme;
  };
  $("#theme-btn").onclick = cycle; $("#theme-item").onclick = cycle;
}

/* Page-level gate: mirrors withTenant() steps 3 (module gate) and 4 (RBAC). */
function guardPage(page, scope) {
  const b = document.body;
  const roles = (b.dataset.roles || "").split(" ").filter(Boolean);
  const mod = b.dataset.module;
  let blocked = null;

  if (scope === "tenant" && state.role === "super_admin") {
    blocked = { icon: "shield-off", title: "No routine access to tenant HR data",
      text: "Super Admins manage tenants, modules and devices from the platform console. Tenant HR records are not visible here.",
      cta: `<a class="btn" href="admin-tenants.html">${icon("building-2")} Go to platform console</a>` };
  } else if (scope === "platform" && state.role !== "super_admin") {
    blocked = { icon: "lock", title: "403 — Not allowed", text: "This area is only available to platform operators." };
  } else if (mod && !state.modules[mod]) {
    blocked = { icon: "package-x", title: `${MODULES[mod]} is not enabled`,
      text: "Your company has not subscribed to this module, or the subscription has expired. Contact your administrator to enable it.",
      cta: `<a class="btn btn-outline" href="${firstAllowedPage()}">Back to home</a>` };
  } else if (roles.length && !roles.includes(state.role)) {
    blocked = { icon: "lock", title: "403 — You don't have access to this page",
      text: `The ${ROLES[state.role].label} role can't view this page.`,
      cta: `<a class="btn btn-outline" href="${firstAllowedPage()}">Back to home</a>` };
  }
  if (blocked) {
    page.innerHTML = `<div class="card"><div class="empty" style="padding:5rem 1.5rem">
      <div class="empty-icon">${icon(blocked.icon)}</div><h2>${blocked.title}</h2><p>${blocked.text}</p>
      <div class="mt-2">${blocked.cta || ""}</div></div></div>`;
  }
}

function firstAllowedPage() {
  if (state.role === "super_admin") return "admin-tenants.html";
  if (state.role === "employee") return state.modules.ess ? "ess.html" : "login.html";
  return "dashboard.html";
}

/* Role-/module-aware elements anywhere in the page. */
function applyVisibility() {
  $$("[data-roles]").forEach((el) => {
    if (el === document.body) return;
    if (!el.dataset.roles.split(" ").includes(state.role)) el.hidden = true; // only hide — never un-hide
  });
  $$("[data-module-only]").forEach((el) => { if (!state.modules[el.dataset.moduleOnly]) el.hidden = true; });
}

/* Demo data states: [data-states] container with [data-state=data|loading|empty|error] children. */
function applyViewState() {
  $$("[data-states]").forEach((box) => {
    const has = $$(":scope > [data-state]", box).map((e) => e.dataset.state);
    const want = has.includes(state.view) ? state.view : "data";
    $$(":scope > [data-state]", box).forEach((e) => { e.hidden = e.dataset.state !== want; });
  });
}

/* ---------------- prototype control bar ---------------- */
function renderProtoBar() {
  if (document.body.dataset.proto === "none") return;
  const bar = document.createElement("div");
  bar.className = "proto-bar";
  bar.setAttribute("aria-label", "Prototype controls");
  bar.innerHTML = `
    <span class="tag">Prototype</span>
    <label class="row" style="gap:.25rem">${icon("user-cog")}
      <select id="pb-role" aria-label="View as role">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${k === state.role ? "selected" : ""}>${v.label}</option>`).join("")}</select></label>
    <button id="pb-mod">${icon("package")} Modules</button>
    <select id="pb-view" aria-label="Data state">${["data", "loading", "empty", "error"].map((v) => `<option ${v === state.view ? "selected" : ""}>${v}</option>`).join("")}</select>
    <a href="index.html" style="padding:.25rem .5rem" title="All screens">${icon("layout-grid")}</a>`;
  document.body.appendChild(bar);

  const panel = document.createElement("div");
  panel.className = "proto-panel card"; panel.hidden = true;
  panel.innerHTML = `<div class="card-header"><div><div class="card-title">Tenant modules</div>
    <div class="card-desc">Simulates <span class="mono">tenant_modules</span>. Menu and page gates update immediately (BO-1).</div></div></div>
    <div class="card-content stack">${Object.entries(MODULES).map(([k, v]) => `
      <label class="row-between"><span>${v} <span class="mono muted">${k}</span></span>
      <span class="switch"><input type="checkbox" data-mod="${k}" ${state.modules[k] ? "checked" : ""}/><span></span></span></label>`).join("")}</div>`;
  document.body.appendChild(panel);

  $("#pb-role").onchange = (e) => { store.set("role", e.target.value); location.reload(); };
  $("#pb-view").onchange = (e) => { state.view = e.target.value; store.set("view", state.view); applyViewState(); };
  $("#pb-mod").onclick = () => { panel.hidden = !panel.hidden; };
  $$("[data-mod]", panel).forEach((cb) => cb.onchange = () => {
    state.modules[cb.dataset.mod] = cb.checked; store.set("modules", state.modules); location.reload();
  });
}

/* ---------------- components ---------------- */
function initTabs() {
  $$("[data-tabs]").forEach((root) => {
    const own = (el) => el.parentElement.closest("[data-tabs]") === root;
    const tabs = $$("[role=tab]", root).filter(own);
    const show = (id) => {
      tabs.forEach((t) => t.setAttribute("aria-selected", t.dataset.tab === id));
      $$("[data-panel]", root).filter(own).forEach((p) => { p.hidden = p.dataset.panel !== id; });
    };
    tabs.forEach((t) => (t.onclick = () => show(t.dataset.tab)));
    show((tabs.find((t) => t.getAttribute("aria-selected") === "true") || tabs[0]).dataset.tab);
  });
  $$("[data-segmented]").forEach((g) => $$("button", g).forEach((b) => b.addEventListener("click", () => {
    $$("button", g).forEach((x) => x.setAttribute("aria-pressed", x === b));
  })));
}

function initOverlays() {
  document.addEventListener("click", (e) => {
    const opener = e.target.closest("[data-open]");
    if (opener) { const d = document.getElementById(opener.dataset.open); d && d.showModal(); }
    const closer = e.target.closest("[data-close]");
    if (closer) closer.closest("dialog").close();
    const trig = e.target.closest("[data-dropdown-trigger]");
    $$(".dropdown.open").forEach((d) => { if (!trig || d !== trig.parentElement) d.classList.remove("open"); });
    if (trig) trig.parentElement.classList.toggle("open");
    const t = e.target.closest("[data-toast]");
    if (t && t.tagName !== "FORM") toast(t.dataset.toast, t.dataset.toastDesc);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") $$(".dropdown.open").forEach((d) => d.classList.remove("open")); });
  document.addEventListener("submit", (e) => {
    const f = e.target;
    if (!f.dataset.toast) return;
    e.preventDefault();
    const d = f.closest("dialog"); d && d.close();
    toast(f.dataset.toast, f.dataset.toastDesc);
  });
  // select-all checkbox for tables
  $$("[data-select-all]").forEach((cb) => cb.onchange = () => {
    $$("tbody .checkbox", cb.closest("table")).forEach((c) => (c.checked = cb.checked));
    const bar = document.getElementById(cb.dataset.selectAll);
    if (bar && (!bar.dataset.roles || bar.dataset.roles.split(" ").includes(state.role))) bar.hidden = !cb.checked;
  });
}

function toast(title, desc = "", kind = "success") {
  let t = $(".toaster");
  if (!t) { t = document.createElement("div"); t.className = "toaster"; t.setAttribute("role", "status"); document.body.appendChild(t); }
  const el = document.createElement("div");
  el.className = "toast " + kind;
  el.innerHTML = `${icon(kind === "error" ? "circle-x" : "circle-check")}<div><div style="font-weight:500">${title}</div>${desc ? `<div class="small muted">${desc}</div>` : ""}</div>`;
  t.appendChild(el); refreshIcons();
  setTimeout(() => el.remove(), 3500);
}
window.toast = toast;

/* ---------------- charts (stand-in for shadcn Charts) ----------------
   <div class="chart" data-chart='{ "type": "bar", "labels": [...], "series": [{ "name", "color", "data": [...] }] }'></div>
   type      bar | line | donut
   stacked   bar only — stack series bottom → top
   tips      full x-label per point for the tooltip (e.g. "Fri 25 Sep")
   rate      { "label": "Attendance", "of": [0, 1] } → tooltip footer = sum(of) / total
   annotateLast  direct-label the latest column / point only (selective labelling)
   unit, max, height, label (aria)
   Mark spec (dataviz skill): bars ≤ 24px with a 4px rounded data-end and square baseline, 2px surface gap
   between stacked segments, solid hairline grid, 2px lines with a soft area wash, a hover/focus tooltip on
   every column or x-position. In the app: ChartContainer + Recharts with the same tokens and spacing. */
function niceScale(max, ticks = 5) {
  const raw = max / ticks, mag = 10 ** Math.floor(Math.log10(raw || 1)), norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
  return { step, max: Math.ceil(max / step) * step || step };
}
const fmt = (v) => v.toLocaleString("en-IN", { maximumFractionDigits: 1 });
let chartSeq = 0;

function renderCharts() {
  $$("[data-chart]").forEach((el) => {
    const c = JSON.parse(el.dataset.chart);
    if (c.type === "donut") return donut(el, c);
    let drawnAt = 0;
    const draw = () => {
      const w = el.clientWidth;
      if (!w || Math.abs(w - drawnAt) < 4) return; // hidden tab or no real change
      c.noAnim = drawnAt > 0; // animate only the first real render
      drawnAt = w;
      cartesian(el, c, w);
    };
    draw();
    if (window.ResizeObserver) new ResizeObserver(draw).observe(el);
  });
}

function cartesian(el, c, W) {
  const S = c.series, n = c.labels.length, H = c.height || 240;
  const P = { l: 40, r: 8, t: c.annotateLast ? 34 : 12, b: 26 };
  const iw = W - P.l - P.r, ih = H - P.t - P.b, band = iw / n;
  const totals = c.labels.map((_, i) => c.stacked ? S.reduce((s, x) => s + x.data[i], 0) : Math.max(...S.map((x) => x.data[i])));
  const sc = niceScale(c.max || Math.max(...totals));
  const y = (v) => P.t + ih - (v / sc.max) * ih;
  const cx = (i) => P.l + band * i + band / 2;
  const anim = !c.noAnim, id = "c" + ++chartSeq;
  el.classList.remove("hovering"); // a resize redraw must not inherit a stale hover state
  let grid = "", marks = "", over = "";

  for (let v = sc.step; v <= sc.max + 1e-9; v += sc.step)
    grid += `<line class="grid-line" x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}"/>`;
  for (let v = 0; v <= sc.max + 1e-9; v += sc.step)
    grid += `<text x="${P.l - 10}" y="${y(v) + 3.5}" text-anchor="end">${fmt(v)}${c.unit || ""}</text>`;

  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(iw / 34))));
  c.labels.forEach((l, i) => {
    const last = i === n - 1;
    if (i % every === 0 || (last && (n - 1) % every >= Math.ceil(every / 2)))
      grid += `<text class="${last && c.annotateLast ? "x-now" : ""}" x="${cx(i)}" y="${H - 7}" text-anchor="middle">${l}</text>`;
  });

  const roundTop = (x, yt, w, h, r) => {
    r = Math.min(r, h, w / 2);
    return `M${x},${yt + h}V${yt + r}Q${x},${yt} ${x + r},${yt}H${x + w - r}Q${x + w},${yt} ${x + w},${yt + r}V${yt + h}Z`;
  };

  if (c.type === "bar") {
    const groups = c.stacked ? 1 : S.length, GAP = 2;
    const bw = Math.min(24, Math.max(6, (band * 0.58 - GAP * (groups - 1)) / groups));
    c.labels.forEach((_, i) => {
      marks += `<rect class="band" data-i="${i}" x="${P.l + band * i + 2}" y="${P.t - 6}" width="${band - 4}" height="${ih + 6}" rx="6"/>`;
    });
    c.labels.forEach((_, i) => {
      let col = "";
      const x0 = cx(i) - (bw * groups + GAP * (groups - 1)) / 2;
      if (c.stacked) {
        const topIdx = S.map((s) => s.data[i]).findLastIndex((v) => v > 0);
        let acc = 0;
        S.forEach((s, si) => {
          const v = s.data[i]; if (!v) return;
          const yt = y(acc + v), yb = y(acc) - (acc > 0 ? GAP : 0), h = Math.max(yb - yt, 0.5);
          col += si === topIdx
            ? `<path d="${roundTop(x0, yt, bw, h, 4)}" fill="${s.color}"/>`
            : `<rect x="${x0}" y="${yt}" width="${bw}" height="${h}" fill="${s.color}"/>`;
          acc += v;
        });
      } else {
        S.forEach((s, si) => {
          const v = s.data[i], yt = y(v);
          col += `<path d="${roundTop(x0 + si * (bw + GAP), yt, bw, y(0) - yt, 4)}" fill="${s.color}"/>`;
        });
      }
      marks += `<g class="col${anim ? " grow" : ""}" data-i="${i}" style="animation-delay:${i * 35}ms">${col}</g>`;
    });
    if (c.annotateLast) {
      const i = n - 1, val = c.rate ? rateOf(c, i) : fmt(totals[i]) + (c.unit || "");
      over += `<g class="${anim ? "fade" : ""}" style="animation-delay:${n * 35 + 250}ms">
        <text class="annot-sub" x="${cx(i)}" y="${y(totals[i]) - 22}" text-anchor="middle">Today</text>
        <text class="annot" x="${cx(i)}" y="${y(totals[i]) - 8}" text-anchor="middle">${val}</text></g>`;
    }
  } else {
    S.forEach((s, si) => {
      const pts = s.data.map((v, i) => [cx(i), y(v)]);
      const d = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + "," + p[1].toFixed(1)).join("");
      if (c.area) {
        marks += `<defs><linearGradient id="${id}g${si}" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stop-color="${s.color}" stop-opacity=".22"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient></defs>
          <path class="${anim ? "fade" : ""}" d="${d}L${pts[n - 1][0]},${y(0)}L${pts[0][0]},${y(0)}Z" fill="url(#${id}g${si})"/>`;
      }
      marks += `<path class="${anim ? "draw" : ""}" pathLength="1" d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      const [lx, ly] = pts[n - 1];
      marks += `<circle class="dot ${anim ? "fade" : ""}" style="animation-delay:.8s" cx="${lx}" cy="${ly}" r="4" fill="${s.color}"/>`;
      if (c.annotateLast && si === 0)
        over += `<text class="annot ${anim ? "fade" : ""}" style="animation-delay:.8s" x="${lx}" y="${ly - 12}" text-anchor="end">${fmt(s.data[n - 1])}${c.unit || ""}</text>`;
      over += `<circle class="dot hover-dot" data-s="${si}" r="4.5" fill="${s.color}" style="opacity:0"/>`;
    });
    grid += `<line class="crosshair" x1="0" x2="0" y1="${P.t}" y2="${y(0)}"/>`;
  }

  let hits = "";
  c.labels.forEach((l, i) => {
    hits += `<rect class="hit" data-i="${i}" tabindex="0" aria-label="${(c.tips && c.tips[i]) || l}" x="${P.l + band * i}" y="${P.t - 6}" width="${band}" height="${ih + P.b + 6}"/>`;
  });

  el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${c.label || "Chart"}">
    ${grid}${marks}<line class="base-line" x1="${P.l}" x2="${W - P.r}" y1="${y(0)}" y2="${y(0)}"/>${over}${hits}</svg>`;
  el.appendChild(legendEl(c));
  const tip = document.createElement("div");
  tip.className = "chart-tip"; tip.setAttribute("role", "status");
  el.appendChild(tip);

  const svg = $("svg", el);
  const activate = (i) => {
    el.classList.add("hovering");
    $$(".col, .band", el).forEach((g) => g.classList.toggle("on", +g.dataset.i === i));
    if (c.type === "line") {
      const ch = $(".crosshair", el); ch.setAttribute("x1", cx(i)); ch.setAttribute("x2", cx(i)); ch.style.opacity = 1;
      $$(".hover-dot", el).forEach((d) => { d.setAttribute("cx", cx(i)); d.setAttribute("cy", y(S[+d.dataset.s].data[i])); d.style.opacity = 1; });
    }
    fillTip(tip, c, i, totals[i]);
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = cx(i) + band / 2 + 6;
    if (left + tw > W) left = cx(i) - band / 2 - 6 - tw;
    const top = Math.min(Math.max(0, y(totals[i]) - th / 2), H - th - P.b);
    tip.style.left = Math.max(0, left) + "px"; tip.style.top = top + "px";
    tip.classList.add("show");
  };
  const clear = () => {
    el.classList.remove("hovering");
    $$(".on", el).forEach((g) => g.classList.remove("on"));
    const ch = $(".crosshair", el); if (ch) ch.style.opacity = 0;
    $$(".hover-dot", el).forEach((d) => (d.style.opacity = 0));
    tip.classList.remove("show");
  };
  svg.addEventListener("pointermove", (e) => { const h = e.target.closest(".hit"); if (h) activate(+h.dataset.i); });
  svg.addEventListener("pointerleave", clear);
  svg.addEventListener("focusin", (e) => { const h = e.target.closest(".hit"); if (h) activate(+h.dataset.i); });
  svg.addEventListener("focusout", clear);
  svg.addEventListener("keydown", (e) => {
    const h = e.target.closest(".hit"); if (!h) return;
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0; if (!step) return;
    e.preventDefault();
    const next = $(`.hit[data-i="${+h.dataset.i + step}"]`, svg); if (next) next.focus();
  });
}

function rateOf(c, i) {
  const tot = c.series.reduce((s, x) => s + x.data[i], 0);
  const part = c.rate.of.reduce((s, k) => s + c.series[k].data[i], 0);
  return ((part / tot) * 100).toFixed(1) + "%";
}

// Built with textContent — series names can come from tenant data.
function fillTip(tip, c, i, total) {
  tip.replaceChildren();
  const add = (parent, tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; parent.appendChild(e); return e; };
  add(tip, "div", "tt-title", (c.tips && c.tips[i]) || c.labels[i]);
  const rows = c.stacked ? [...c.series].reverse() : c.series; // stacked: read top → bottom like the column
  rows.forEach((s) => {
    const r = add(tip, "div", "tt-row");
    add(r, "span", "tt-key").style.background = s.color;
    add(r, "span", "tt-val", fmt(s.data[i]) + (c.unit || ""));
    add(r, "span", "tt-name", s.name);
  });
  if (c.rate || c.stacked) {
    const f = add(tip, "div", "tt-foot");
    add(f, "span", null, c.rate ? c.rate.label : "Total");
    add(f, "b", null, c.rate ? rateOf(c, i) : fmt(total));
  }
}

function legendEl(c) {
  const box = document.createElement("div");
  box.className = "legend";
  if (c.series.length < 2) return box; // one series: the card title names it
  c.series.forEach((s) => {
    const item = document.createElement("span"), key = document.createElement("i");
    if (c.type === "line") key.className = "line";
    key.style.background = s.color;
    item.append(key, document.createTextNode(s.name));
    box.appendChild(item);
  });
  return box;
}

function donut(el, c) {
  const total = c.series.reduce((s, x) => s + x.value, 0), R = 72, r = 52, cx = 90, cy = 90;
  let a = -Math.PI / 2, g = "";
  const p = (ang, rad) => `${(cx + rad * Math.cos(ang)).toFixed(2)},${(cy + rad * Math.sin(ang)).toFixed(2)}`;
  c.series.forEach((s) => {
    const a2 = a + (s.value / total) * Math.PI * 2, large = a2 - a > Math.PI ? 1 : 0;
    g += `<path d="M${p(a, R)} A${R},${R} 0 ${large} 1 ${p(a2, R)} L${p(a2, r)} A${r},${r} 0 ${large} 0 ${p(a, r)}Z" fill="${s.color}" stroke="var(--card)" stroke-width="2" stroke-linejoin="round"><title>${s.name}: ${s.value}</title></path>`;
    a = a2;
  });
  g += `<text x="${cx}" y="${cy + 2}" text-anchor="middle" style="font-size:24px;font-weight:600;fill:var(--foreground)">${c.center ?? total}</text><text x="${cx}" y="${cy + 20}" text-anchor="middle">${c.centerLabel || "total"}</text>`;
  el.innerHTML = `<svg class="fade" viewBox="0 0 180 180" style="max-width:200px;margin:0 auto" role="img" aria-label="${c.label || "Chart"}">${g}</svg>`;
  const lg = legendEl({ series: c.series.map((s) => ({ ...s, name: `${s.name} · ${s.value}` })) });
  lg.style.justifyContent = "center";
  el.appendChild(lg);
}

/* live clock for ESS / web check-in */
function initClocks() {
  const els = $$("[data-clock]");
  if (!els.length) return;
  const tick = () => els.forEach((e) => (e.textContent = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false, timeZone: "Asia/Kolkata" })));
  tick(); setInterval(tick, 1000);
}

/* ---------------- boot ---------------- */
document.addEventListener("DOMContentLoaded", () => {
  renderShell();
  applyVisibility();
  applyViewState();
  initTabs();
  initOverlays();
  renderCharts();
  initClocks();
  renderProtoBar();
  refreshIcons();
});
