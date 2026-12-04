"use strict";
const $ = (s) => document.querySelector(s),
  esc = (s) =>
    String(s ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
const money = (n) => (Number(n || 0) / 100).toFixed(2),
  fmtMoney = (n) => {
    const neg = Number(n || 0) < 0;
    const abs = Math.abs(Number(n || 0)) / 100;
    const str = abs.toLocaleString("zh-CN", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
    return (neg ? "−¥" : "¥") + str;
  },
  cents = (s) => {
    if (!/^\d+(\.\d{1,2})?$/.test(String(s)))
      throw Error("金额须为非负数，最多两位小数");
    const [a, b = ""] = String(s).split(".");
    const n = Number(a) * 100 + Number((b + "00").slice(0, 2));
    if (!Number.isSafeInteger(n) || n > 100000000000) throw Error("金额过大");
    return n;
  };
const id = () =>
    Date.now().toString(36) + Math.random().toString(36).slice(2, 10),
  date = (t) => new Date(t).toLocaleString("zh-CN"),
  shortDate = (t) => {
    if (!t) return "";
    const d = new Date(t);
    const pad = (v) => String(v).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  },
  dayOffset = (offsetDays = 0) =>
    new Date(
      Date.now() +
        offsetDays * 86400000 -
        new Date().getTimezoneOffset() * 60000,
    )
      .toISOString()
      .slice(0, 10),
  today = () => dayOffset(0),
  relTime = (t) => {
    if (!t) return "";
    const diff = Date.now() - t;
    if (diff < 60000) return "刚刚";
    if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
    if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`;
    const days = Math.floor(diff / 86400000);
    if (days < 30) return `${days} 天前`;
    return shortDate(t);
  },
  dayGroupLabel = (t) => {
    const d = new Date(t - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10);
    if (d === today()) return "今天";
    if (d === dayOffset(-1)) return "昨天";
    const [y, m, day] = d.split("-");
    return `${y} 年 ${Number(m)} 月 ${Number(day)} 日`;
  };
const requestId = () =>
  `REQ-${today().replace(/-/g, "")}-${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, "0")}`;
const link = (s) => {
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:")
      return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(s)} ↗</a>`;
  } catch {}
  return esc(s);
};
const E = esc,
  val = (name, root = document) =>
    root.querySelector(`[name="${name}"]`)?.value.trim() || "",
  field = (
    name,
    label,
    value = "",
    required = true,
    type = "text",
    extra = "",
  ) =>
    `<label><span>${label}${required ? "" : '<span class="opt-tag">（选填）</span>'}</span><input name="${name}" type="${type}" ${type === "number" ? 'step="0.01" min="0" inputmode="decimal"' : ""} value="${E(value)}" ${required ? "required" : ""} ${extra}></label>`,
  moneyField = (name, label, value = "") =>
    `<label><span>${label}</span><div class="money-input-wrap"><span class="money-prefix">¥</span><input name="${name}" type="number" step="0.01" min="0" inputmode="decimal" value="${E(value)}" placeholder="0.00" required></div></label>`,
  dayField = (name, label, value = today()) =>
    `<label><span>${label}</span><input name="${name}" type="date" value="${E(value)}" required><div class="day-shortcuts"><button type="button" class="pill-btn" data-set-day="${today()}">今天</button><button type="button" class="pill-btn" data-set-day="${dayOffset(-1)}">昨天</button></div></label>`;
let db,
  state = {},
  session,
  page = "new",
  draftType = "drug",
  draft = [{}],
  loading = true,
  editing = false,
  busy = false,
  toastTimer,
  connectionState = null,
  buyTab = "pending",
  pendingRedraw = false,
  timeoutUncertain = false,
  cancelModal = null,
  recentOrderId = null,
  mineTab = "ongoing";
const PAGES = [
  "new",
  "mine",
  "approve",
  "buy",
  "more",
  "history",
  "stats",
  "logs",
  "people",
  "backup",
  "password",
];
const filterMemory = { history: {}, logs: {}, mine: {}, buy: {} };
const uncertainTransactions = new Set();
// Filters are remembered per browser session, so they must not carry over to the next
// person who signs in on the same device.
function resetFilters() {
  for (const key of Object.keys(filterMemory)) filterMemory[key] = {};
  delete window.statMonth;
  delete window.statType;
  delete window.statPerson;
}

function updateBanner() {
  const el = $("#update-banner");
  if (!el) return;
  el.hidden = !pendingRedraw;
}
const secondaryPages = [
  "history",
  "stats",
  "logs",
  "people",
  "backup",
  "password",
];
const pageHash = (key) =>
  secondaryPages.includes(key) ? `#/more/${key}` : `#/${key}`;
function parsePageHash() {
  return PAGES.find((key) =>
    [pageHash(key), `#${key}`].includes(location.hash),
  );
}
function goPage(next) {
  if (!PAGES.includes(next)) next = "new";
  if (page === "new" && next !== "new") saveDraft();
  if (next === "buy" && page !== "buy") buyTab = "pending";
  page = next;
  editing = false;
  pendingRedraw = false;
  updateBanner();
  if (location.hash !== pageHash(next)) location.hash = pageHash(next);
  render();
}
window.addEventListener("hashchange", () => {
  const next = parsePageHash();
  if (next === page) return;
  if (cancelModal) cancelModal();
  if (page === "new") saveDraft();
  page = PAGES.includes(next) ? next : "new";
  if (page === "buy") buyTab = "pending";
  editing = false;
  pendingRedraw = false;
  updateBanner();
  render();
});

const role = (r) => !!(session?.roles?.admin || session?.roles?.[r]);
function updateNetworkWarning() {
  const warning = $("#network-warning");
  if (!warning) return;
  warning.textContent = timeoutUncertain
    ? "操作超时，结果可能已提交；请先核对后再重试。"
    : "网络已断开，恢复后自动同步。";
  warning.hidden = connectionState !== false && !timeoutUncertain;
  const submit = $("#modal button[type=submit]");
  if (submit && $("#modal").open && $("#modal").dataset.readOnly !== "true")
    submit.disabled = connectionState === false;
}
function toast(s, isError = false) {
  const el = $("#toast");
  el.textContent = s;
  el.classList.toggle("is-error", !!isError);
  el.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => (el.style.display = "none"),
    isError ? 4000 : 2500,
  );
}
// A single dialog is reused for forms and confirmations; closing it never saves.
function modalForm({
  title,
  description = "",
  readOnly = false,
  fields = "",
  submit = "保存",
  danger = false,
}) {
  const dialog = $("#modal");
  if (dialog.open) return Promise.resolve(null);
  dialog.innerHTML = `<form id="modal-form" class="modal-sheet"><div class="sheet-handle"></div><div class="modal-head"><div><h2 id="modal-title">${E(title)}</h2></div><button type="button" class="icon-button" id="modal-close" aria-label="关闭">${icon("close")}</button></div>${description ? `<p class="modal-description">${E(description)}</p>` : ""}<div class="modal-fields">${fields}</div><div class="modal-actions"><button type="button" class="secondary" id="modal-cancel">取消</button><button type="submit" ${connectionState === false && !readOnly ? "disabled" : ""} class="${danger ? "danger" : ""}">${E(submit)}</button></div></form>`;
  dialog.dataset.readOnly = String(readOnly);
  dialog.querySelectorAll("[data-set-day]").forEach((btn) => {
    btn.onclick = () => {
      const input = btn.closest("label")?.querySelector('input[type="date"]');
      if (input) input.value = btn.dataset.setDay;
    };
  });
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cancelModal = null;
      if (dialog.open) dialog.close();
      resolve(result);
      if (
        pendingRedraw &&
        !(editing && ["new", "approve", "password"].includes(page))
      ) {
        pendingRedraw = false;
        updateBanner();
        setTimeout(() => {
          if (!dialog.open && !editing) render();
        }, 0);
      }
    };
    dialog.oncancel = (event) => {
      event.preventDefault();
      finish(null);
    };
    cancelModal = () => finish(null);
    dialog.querySelector("#modal-close").onclick = () => finish(null);
    dialog.querySelector("#modal-cancel").onclick = () => finish(null);
    dialog.querySelector("form").onsubmit = (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      if (connectionState === false && !readOnly) return;
      for (const control of form.querySelectorAll("[required]")) {
        if (control.type !== "checkbox" && !control.value.trim()) {
          control.setCustomValidity("请填写此项");
          control.addEventListener(
            "input",
            () => control.setCustomValidity(""),
            { once: true },
          );
        }
      }
      if (!form.reportValidity()) return;
      const result = {};
      for (const control of form.elements) {
        if (!control.name) continue;
        result[control.name] =
          control.type === "checkbox" ? control.checked : control.value.trim();
      }
      finish(result);
    };
    dialog.showModal();
  });
}
function confirmDialog(title, description, reasonLabel = "", submit = "确认") {
  return modalForm({
    title,
    description,
    fields: reasonLabel ? field("reason", reasonLabel) : "",
    submit,
    danger: true,
  });
}

function user() {
  return state.users?.[session?.id];
}
function active() {
  const u = user();
  return u && u.active && u.version === session.version;
}
function log(root, kind, action, detail) {
  root.logs ??= {};
  root.logs[id()] = {
    kind,
    action,
    detail,
    actor: session?.name || "系统",
    at: Date.now(),
  };
}
async function change(fn, submitButton) {
  if (busy) throw Error("操作正在提交，请稍候");
  if (connectionState === false) throw Error("网络已断开，请恢复连接后再提交");
  busy = true;
  const actor = session;
  const originalButton = submitButton?.innerHTML;
  if (submitButton) {
    submitButton.disabled = true;
    submitButton.innerHTML =
      '<span class="submit-spinner" aria-hidden="true"></span>提交中…';
  }
  let error = "",
    timedOut = false,
    timer;
  const transactionToken = {};
  try {
    const transaction = db.ref().transaction(
      (root) => {
        if (timedOut) return;
        try {
          root ??= {};
          if (session !== actor || !activeIn(root))
            throw Error("登录已失效，请重新登录");
          fn(root);
          return root;
        } catch (e) {
          error = e.message;
          return;
        }
      },
      undefined,
      false,
    );
    transaction.then(
      (result) => {
        if (timedOut) {
          uncertainTransactions.delete(transactionToken);
          timeoutUncertain = uncertainTransactions.size > 0;
          updateNetworkWarning();
          if (result.committed) toast("先前操作已完成，请核对记录");
        }
      },
      () => {
        if (timedOut) {
          uncertainTransactions.delete(transactionToken);
          timeoutUncertain = uncertainTransactions.size > 0;
          updateNetworkWarning();
        }
      },
    );
    const result = await Promise.race([
      transaction,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          uncertainTransactions.add(transactionToken);
          timeoutUncertain = true;
          updateNetworkWarning();
          reject(Error("网络超时，请检查连接后重试"));
        }, 12000);
      }),
    ]);
    if (!result.committed) throw Error(error || "数据已变化，请刷新重试");
    editing = false;
    state = result.snapshot.val() || {};
    pendingRedraw = false;
    updateBanner();
    render();
  } finally {
    clearTimeout(timer);
    busy = false;
    if (submitButton?.isConnected) {
      submitButton.innerHTML = originalButton;
      submitButton.disabled = false;
    }
  }
}

function activeIn(root) {
  let u = root.users?.[session?.id];
  return u && u.active && u.version === session.version;
}
function authorize(root, mode, oid) {
  const u = root.users?.[session.id],
    o = oid && root.orders?.[oid];
  if (!u?.active) throw Error("账号已停用");
  if (mode === "approver" && !u.roles?.admin && !u.roles?.approver)
    throw Error("审批人权限已失效");
  if (mode === "admin" && !u.roles?.admin) throw Error("系统管理员权限已失效");
  if (mode === "applicant" && (!o || o.applicant !== session.id))
    throw Error("只能操作自己的申请");
  if (mode === "buyer" && (!o || (!u.roles?.admin && o.buyer !== session.id)))
    throw Error("只能处理指派给自己的申请");
  if (
    mode === "buyer" &&
    !u.roles?.admin &&
    !u.roles?.[o.type === "drug" ? "drugBuyer" : "testBuyer"]
  )
    throw Error("采购角色已失效");
}
function handle(p) {
  Promise.resolve(p).catch((e) => toast(e.message || String(e), true));
}
function saveSession() {
  localStorage.setItem("lab-session", JSON.stringify(session));
}
function login() {
  const name = val("name"),
    pass = val("password");
  const found = Object.entries(state.users || {}).find(
    ([, u]) => u.name === name && u.active,
  );
  if (!found) throw Error("姓名不在启用名单中");
  const [uid, u] = found;
  if (!u.password) {
    if (pass.length < 6) throw Error("口令至少 6 位");
    if (pass !== val("confirm")) throw Error("两次输入的口令不一致");
    return db
      .ref()
      .transaction(
        (root) => {
          const x = root?.users?.[uid];
          if (!x || !x.active || x.password) return;
          x.password = pass;
          x.version = (x.version || 0) + 1;
          root.logs ??= {};
          root.logs[id()] = {
            kind: "person",
            action: "设置口令",
            actor: x.name,
            at: Date.now(),
            detail: "首次设置或重置后设置",
          };
          return root;
        },
        undefined,
        false,
      )
      .then((res) => {
        if (!res.committed) throw Error("账号状态已变化，请重试");
        const current = res.snapshot.val().users[uid];
        session = {
          id: uid,
          name: current.name,
          version: current.version,
          roles: current.roles || {},
        };
        saveSession();
        resetFilters();
        loadDraft();
        render();
      });
  }
  if (u.password !== pass) throw Error("姓名或口令不正确");
  session = { id: uid, name: u.name, version: u.version, roles: u.roles || {} };
  saveSession();
  resetFilters();
  loadDraft();
  render();
}
function renderLogin() {
  const users = Object.values(state.users || {})
    .filter((u) => u.active)
    .map((u) => `<option value="${E(u.name)}">`)
    .join("");
  $("#who").textContent = "";
  $("#nav").innerHTML = "";
  $("#app").innerHTML =
    `<div class="card login-card"><h2>登录组内申购</h2><p class="muted">输入或选择名单中的姓名。首次使用或口令重置后，请设置至少 6 位口令。</p><form id="login"><label><span>姓名</span><input name="name" list="names" placeholder="选择或输入姓名" required><datalist id="names">${users}</datalist></label>${field("password", "口令", "", true, "password")}<div id="login-confirm" hidden>${field("confirm", "再次输入以确认口令", "", false, "password")}</div><button style="width:100%;margin-top:8px">登录</button></form></div>`;
  const updateConfirmation = () => {
    const name = val("name", $("#login"));
    const match = Object.values(state.users || {}).find(
      (u) => u.active && u.name === name,
    );
    $("#login-confirm").hidden = !(match && !match.password);
  };
  $("#login [name=name]").addEventListener("input", updateConfirmation);
  $("#login [name=name]").addEventListener("change", updateConfirmation);
  $("#login").onsubmit = (e) => {
    e.preventDefault();
    try {
      handle(login());
    } catch (err) {
      toast(err.message, true);
    }
  };
}

const icons = {
  new: '<path d="M12 5v14M5 12h14"/>',
  mine: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  approve: '<path d="M5 12l4 4L19 6"/>',
  buy: '<path d="M4 7h16l-1.5 12h-13zM8 7a4 4 0 0 1 8 0"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  history:
    '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>',
  stats: '<path d="M4 20h16M7 17v-5M12 17V6M17 17V9"/>',
  logs: '<path d="M5 5h14M5 10h14M5 15h14M5 20h9"/>',
  people:
    '<circle cx="9" cy="8" r="3"/><path d="M3 20v-2a6 6 0 0 1 12 0v2M17 5a3 3 0 0 1 0 6M17 14a5 5 0 0 1 4 5v1"/>',
  backup: '<path d="M12 3v12m-4-4 4 4 4-4M4 17v3h16v-3"/>',
  password:
    '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3"/>',
  arrow: '<path d="m9 5 7 7-7 7"/>',
  back: '<path d="m15 5-7 7 7 7"/>',
  close: '<path d="M18 6 6 18M6 6l12 12"/>',
};
function icon(name) {
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ""}</svg>`;
}
function subHeader(title, right = "") {
  return `<div class="page-heading sub-heading"><div class="sub-heading-left"><button type="button" class="back-button" data-back="more" aria-label="返回">${icon("back")}<span>返回</span></button><h2>${E(title)}</h2></div>${right}</div>`;
}
function nav() {
  const canApprove = role("approver");
  const canBuy = role("drugBuyer") || role("testBuyer");
  const primary = [
    ["new", "申请"],
    ["mine", "我的"],
  ];
  if (canApprove) primary.push(["approve", "审批"]);
  if (canBuy) primary.push(["buy", "采购"]);
  primary.push(["more", "更多"]);
  const primaryPages = primary.map(([key]) => key);
  const moreActive = !primaryPages.includes(page) || page === "more";
  $("#who").innerHTML =
    `<span class="user-name">${E(session.name)}</span><button class="logout-button" id="logout">退出</button>`;
  $("#logout").onclick = () => {
    if (cancelModal) cancelModal();
    clearDraft();
    resetFilters();
    session = null;
    draft = [{}];
    draftType = "drug";
    page = "new";
    editing = false;
    pendingRedraw = false;
    updateBanner();
    try {
      localStorage.removeItem("lab-session");
    } catch {}
    try {
      window.history.replaceState(null, "", pageHash("new"));
    } catch {
      location.hash = pageHash("new");
    }
    renderLogin();
  };
  $("#nav").innerHTML = primary
    .map(
      ([key, title]) =>
        `<button class="nav-link ${key === page || (key === "more" && moreActive) ? "is-active" : ""}" data-page="${key}" ${key === page ? 'aria-current="page"' : ""}><span class="nav-icon">${icon(key)}${(() => {
          if (key === "mine")
            return hasMineUnread()
              ? '<span class="nav-dot" aria-label="有状态更新"></span>'
              : "";
          const count =
            key === "approve"
              ? orders().reduce(
                  (n, o) =>
                    n +
                    Object.values(o.items || {}).filter(
                      (x) => x.status === "pending",
                    ).length,
                  0,
                )
              : key === "buy"
                ? orders()
                    .filter((o) => o.buyer === session.id || role("admin"))
                    .reduce(
                      (n, o) =>
                        n +
                        Object.values(o.items || {}).filter(
                          (x) => x.status === "approved",
                        ).length,
                      0,
                    )
                : 0;
          return count
            ? `<span class="nav-badge">${count > 99 ? "99+" : count}</span>`
            : "";
        })()}</span><span>${title}</span></button>`,
    )
    .join("");
  $("#nav").onclick = (event) => {
    const key = event.target.closest("[data-page]")?.dataset.page;
    if (key) {
      goPage(key);
    }
  };
}
function morePage() {
  const records = [],
    management = [];
  if (role("approver")) records.push(["history", "全部申请"]);
  if (role("approver") || role("drugBuyer") || role("testBuyer"))
    records.push(["stats", "支出统计"]);
  if (role("approver"))
    management.push(["logs", "操作日志"], ["people", "人员管理"]);
  if (role("admin")) management.push(["backup", "备份与恢复"]);
  management.push(["password", "修改口令"]);
  const group = (title, links) =>
    links.length
      ? `<section class="workspace-section"><h3>${title}</h3><div class="workspace-list">${links.map(([key, label]) => `<button class="workspace-link" data-workspace="${key}"><span class="workspace-icon">${icon(key)}</span><span>${label}</span><span class="chevron">${icon("arrow")}</span></button>`).join("")}</div></section>`
      : "";
  $("#app").innerHTML =
    `<h2>更多</h2>${group("查询与统计", records)}${group("管理与账号", management)}`;
  $("#app").onclick = (event) => {
    const key = event.target.closest("[data-workspace]")?.dataset.workspace;
    if (key) {
      $("#app").onclick = null;
      goPage(key);
    }
  };
}

function collectSuggestions() {
  const names = new Set(),
    specs = new Set(),
    vendors = new Set();
  for (const o of orders()) {
    if (o.type !== draftType) continue;
    for (const x of Object.values(o.items || {})) {
      if (x.name) names.add(x.name);
      if (x.spec) specs.add(x.spec);
      if (x.vendor && x.vendor !== "待定") vendors.add(x.vendor);
    }
  }
  const opts = (set) =>
    [...set]
      .slice(0, 40)
      .map((v) => `<option value="${E(v)}">`)
      .join("");
  return `<datalist id="dl-name">${opts(names)}</datalist><datalist id="dl-spec">${opts(specs)}</datalist><datalist id="dl-vendor">${opts(vendors)}</datalist>`;
}
function itemInputs(i, item = {}) {
  let drug = draftType === "drug";
  return `<article class="draft" data-i="${i}"><div class="draft-head"><h3>条目 ${i + 1}</h3>${draft.length > 1 ? `<button type="button" class="ghost btn-sm remove" data-i="${i}">移除</button>` : ""}</div>${field("name", drug ? "药品名称" : "测试名称", item.name, true, "text", 'list="dl-name"')}${field("spec", drug ? "规格（如 500 mL/瓶）" : "测试要求", item.spec, true, "text", 'list="dl-spec"')}${field("quantity", drug ? "数量" : "样品数量", item.quantity)}${field("vendor", drug ? "供应商或购买链接（可填待定）" : "送测机构（可填待定）", item.vendor || "待定", true, "text", 'list="dl-vendor"')}${field("note", "补充说明", item.note, false)}</article>`;
}
function draftKey() {
  return session?.id ? `lab-draft:${session.id}` : null;
}
function clearDraft() {
  const key = draftKey();
  if (!key) return;
  try {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  } catch {}
}
function saveDraft(read = true) {
  const key = draftKey();
  if (!key) return;
  if (read && page === "new" && $("#new")) draft = readDraft(true);
  try {
    localStorage.setItem(key, JSON.stringify({ draft, type: draftType }));
  } catch {}
}
function loadDraft() {
  draft = [{}];
  draftType = "drug";
  try {
    const saved = JSON.parse(
      localStorage.getItem(draftKey()) ||
        sessionStorage.getItem(draftKey()) ||
        "null",
    );
    if (
      Array.isArray(saved?.draft) &&
      saved.draft.length &&
      ["drug", "test"].includes(saved.type)
    ) {
      draft = saved.draft;
      draftType = saved.type;
    }
  } catch {}
}
function readDraft(raw = false) {
  return [...document.querySelectorAll(".draft")].map((el) =>
    Object.fromEntries(
      ["name", "spec", "quantity", "vendor", "note"].map((k) => [
        k,
        raw ? el.querySelector(`[name="${k}"]`)?.value || "" : val(k, el),
      ]),
    ),
  );
}
function hasDraftContent() {
  return draft.some(
    (d) =>
      d.name ||
      d.spec ||
      d.quantity ||
      d.note ||
      (d.vendor && d.vendor !== "待定"),
  );
}
function newPage() {
  $("#app").innerHTML =
    `<div class="page-heading"><h2>我要申请</h2><span class="heading-summary">${hasDraftContent() ? "草稿已自动保存" : ""}</span></div><div class="segmented" role="group" aria-label="申请类型"><button type="button" data-type="drug" class="${draftType === "drug" ? "is-active" : ""}" aria-pressed="${draftType === "drug"}">药品采购</button><button type="button" data-type="test" class="${draftType === "test" ? "is-active" : ""}" aria-pressed="${draftType === "test"}">送外测试</button></div>${collectSuggestions()}<form id="new">${draft.map((item, i) => itemInputs(i, item)).join("")}<button type="button" class="btn-dashed" id="add">${icon("new")}<span>新增条目</span></button><div class="sticky-submit"><span class="sticky-submit-info">共 <strong>${draft.length}</strong> 项</span><button type="submit">提交申请</button></div></form>`;
  document.querySelectorAll("[data-type]").forEach((button) => {
    button.onclick = async () => {
      const next = button.dataset.type;
      if (next === draftType) return;
      draft = readDraft(true);
      if (
        hasDraftContent() &&
        !(await modalForm({
          title: "切换申请类型？",
          readOnly: true,
          description: "切换后字段名称会变化，已填内容保留。",
          submit: "切换",
        }))
      )
        return;
      draft = readDraft(true);
      draftType = next;
      saveDraft(false);
      render();
    };
  });
  $("#add").onclick = () => {
    draft = readDraft(true);
    draft.push({});
    saveDraft(false);
    render();
  };
  document.querySelectorAll(".remove").forEach(
    (b) =>
      (b.onclick = () => {
        draft = readDraft(true);
        if (draft.length === 1) return toast("至少保留一项");
        draft.splice(+b.dataset.i, 1);
        saveDraft(false);
        render();
      }),
  );
  $("#new").onsubmit = (e) => {
    e.preventDefault();
    const items = readDraft().map((x) => ({
      ...x,
      id: id(),
      status: "pending",
      payments: {},
      refunds: {},
    }));
    const type = draftType;
    let createdOid = null;
    handle(
      change((root) => {
        root.orders ??= {};
        let oid;
        do {
          oid = requestId();
        } while (root.orders[oid]);
        createdOid = oid;
        root.orders[oid] = {
          id: oid,
          type,
          applicant: session.id,
          applicantName: session.name,
          createdAt: Date.now(),
          revision: 1,
          items: Object.fromEntries(items.map((x) => [x.id, x])),
        };
        log(
          root,
          "business",
          "提交申请",
          JSON.stringify({
            单号: oid,
            类型: type === "drug" ? "药品采购" : "送外测试",
            条目: items.map(({ id, name, spec, quantity, vendor, note }) => ({
              条目编号: id,
              名称: name,
              规格: spec,
              数量: quantity,
              供应商: vendor,
              说明: note,
            })),
          }),
        );
      }, e.currentTarget.querySelector('button[type="submit"]')).then(() => {
        draft = [{}];
        clearDraft();
        recentOrderId = createdOid;
        mineTab = "ongoing";
        page = "mine";
        goPage("mine");
        toast(`已提交 ${items.length} 项申请`);
      }),
    );
  };
}

const statuses = {
  pending: "待审批",
  approved: "待采购",
  rejected: "已驳回",
  done: "已完成",
  withdrawn: "已撤回",
  cancelled: "已取消",
};
function orders() {
  return Object.values(state.orders || {}).sort(
    (a, b) => b.createdAt - a.createdAt,
  );
}
function itemDetail(x, oid, showTimeline = false, orderCreatedAt = null) {
  const payments = Object.entries(x.payments || {}),
    refunds = Object.entries(x.refunds || {});
  const paid = payments.reduce((sum, [, p]) => sum + p.amount, 0),
    refund = refunds.reduce((sum, [, p]) => sum + p.amount, 0);
  const net = paid - refund;
  const recordButtons = (kind, key) =>
    oid && x.status !== "cancelled"
      ? `<span class="record-actions"><button class="ghost" data-act="edit${kind}" data-o="${E(oid)}" data-i="${E(x.id)}" data-record="${E(key)}">修改</button><button class="ghost" data-act="remove${kind}" data-o="${E(oid)}" data-i="${E(x.id)}" data-record="${E(key)}">撤销</button></span>`
      : "";
  const summaryParts = [
    x.spec && x.quantity
      ? `${E(x.spec)} × ${E(x.quantity)}`
      : E(x.spec || x.quantity || ""),
    x.vendor ? link(x.vendor) : "",
  ].filter(Boolean);
  const financeHtml =
    payments.length || refunds.length
      ? `<div class="finance-box">${payments
          .map(
            ([key, p]) =>
              `<div class="record-line"><span class="record-meta">出账 ${E(p.day)}</span><span class="record-amt">${fmtMoney(p.amount)}</span>${recordButtons("payment", key)}</div>`,
          )
          .join("")}${refunds
          .map(
            ([key, p]) =>
              `<div class="record-line"><span class="record-meta">退款 ${E(p.day)} ${E(p.reason)}</span><span class="record-amt is-refund">${fmtMoney(-p.amount)}</span>${recordButtons("refund", key)}</div>`,
          )
          .join("")}${
          payments.length + refunds.length > 1
            ? `<div class="finance-total"><span>合计净额</span><span>${fmtMoney(net)}</span></div>`
            : ""
        }</div>`
      : "";
  const timelineHtml = showTimeline
    ? (() => {
        const steps = [];
        if (orderCreatedAt) steps.push(`提交 ${shortDate(orderCreatedAt)}`);
        if (x.reviewedAt)
          steps.push(
            `${x.status === "rejected" ? "驳回" : "审批"} ${shortDate(x.reviewedAt)}`,
          );
        if (x.doneAt) steps.push(`办结 ${shortDate(x.doneAt)}`);
        return steps.length > 1
          ? `<div class="timeline">${steps
              .map(
                (s) =>
                  `<span class="tl-step"><span class="tl-dot"></span>${E(s)}</span>`,
              )
              .join('<span class="tl-sep">→</span>')}</div>`
          : "";
      })()
    : "";
  return `<div class="item-heading"><b>${E(x.name)}</b><span class="item-heading-right">${payments.length ? `<span class="item-amount">${fmtMoney(net)}</span>` : ""}<span class="badge status-${E(x.status)}">${statuses[x.status] || E(x.status)}</span></span></div><div class="item-summary">${summaryParts.join(" · ")}</div>${x.note ? `<div class="item-quote">说明：${E(x.note)}</div>` : ""}${x.reviewNote ? `<div class="item-reject-box">驳回理由：${E(x.reviewNote)}</div>` : ""}${x.cancelNote ? `<div class="item-quote">取消原因：${E(x.cancelNote)}</div>` : ""}${x.buyNote ? `<div class="item-quote">采购备注：${E(x.buyNote)}</div>` : ""}${x.attachment ? `<div class="item-quote">附件：${link(x.attachment)}</div>` : ""}${financeHtml}${timelineHtml}`;
}
function orderHeader(o) {
  const items = Object.values(o.items || {});
  const counts = {};
  items.forEach((x) => (counts[x.status] = (counts[x.status] || 0) + 1));
  const summaryText = Object.entries(counts)
    .map(([s, n]) => `${statuses[s]} ${n}`)
    .join("，");
  const segs = items
    .map(
      (x) =>
        `<span class="progress-seg seg-${E(x.status)}" style="flex:1"></span>`,
    )
    .join("");
  return `<div class="order-heading"><h3>${o.type === "drug" ? "药品采购" : "送外测试"} · ${E(o.applicantName)}</h3><span class="order-rel-time" title="${E(date(o.createdAt))}">${relTime(o.createdAt)}</span></div><div class="order-meta"><button type="button" class="order-id-btn" data-copy-id="${E(o.id)}" title="点击复制单号">${E(o.id)}</button><span>${date(o.createdAt)}</span></div>${
    items.length
      ? `<div class="progress-wrap"><div class="progress-bar">${segs}</div><div class="progress-text">共 ${items.length} 项 · ${summaryText}</div></div>`
      : ""
  }`;
}

function mineSeenKey() {
  return session?.id ? `lab-mine-seen:${session.id}` : null;
}
function mineStatusSignature() {
  if (!session?.id) return "";
  return orders()
    .filter((o) => o.applicant === session.id)
    .map(
      (o) =>
        o.id +
        ":" +
        Object.values(o.items || {})
          .map(
            (x) => `${x.id}=${x.status}:${x.reviewedAt || 0}:${x.doneAt || 0}`,
          )
          .sort()
          .join(","),
    )
    .sort()
    .join("|");
}
function markMineSeen() {
  const key = mineSeenKey();
  if (!key) return;
  try {
    localStorage.setItem(key, mineStatusSignature());
  } catch {}
}
function hasMineUnread() {
  const key = mineSeenKey();
  if (!key || page === "mine") return false;
  const sig = mineStatusSignature();
  if (!sig) return false;
  try {
    const seen = localStorage.getItem(key);
    if (seen === null) {
      localStorage.setItem(key, sig);
      return false;
    }
    return seen !== sig;
  } catch {
    return false;
  }
}

function itemNet(item) {
  const sum = (records) =>
    Object.values(records || {}).reduce(
      (s, p) => s + Number(p.amount || 0),
      0,
    );
  return sum(item.payments) - sum(item.refunds);
}
function actionsFor(item, order, view) {
  if (view === "mine" && order.applicant === session.id) {
    if (item.status === "pending")
      return [
        ["withdraw", "撤回", "danger"],
        ["edit", "修改", "secondary"],
      ];
    if (["rejected", "done", "withdrawn", "cancelled"].includes(item.status))
      return [
        ["copy", item.status === "rejected" ? "复制重提" : "再来一单", "ghost"],
      ];
    return [];
  }
  if (view !== "buy") return [];
  if (item.status === "done")
    return [
      ["buyinfo", "修改采购信息", "ghost"],
      ["refund", "记录退款", "secondary"],
    ];
  if (item.status !== "approved") return [];
  if (Object.keys(item.payments || {}).length) {
    const actions = [
      ["buyinfo", "采购信息", "ghost"],
      ["payment", "再记一笔", "secondary"],
      ["refund", "记录退款", "secondary"],
      ["done", "办结", ""],
    ];
    if (itemNet(item) === 0) actions.push(["cancel", "取消采购", "danger"]);
    return actions;
  }
  return [
    ["cancel", "取消采购", "danger"],
    ["buyinfo", "采购信息", "secondary"],
    ["payment", "记录出账", ""],
  ];
}
function renderItemActions(item, order, view) {
  const actions = actionsFor(item, order, view);
  if (!actions.length) return "";
  const buttons = (list) =>
    list
      .map(
        ([key, label, style]) =>
          `<button class="btn-sm ${style}" data-act="${key}" data-o="${E(order.id)}" data-i="${E(item.id)}">${label}</button>`,
      )
      .join("");
  const advance = actions.filter(([, , style]) => style !== "danger");
  const danger = actions.filter(([, , style]) => style === "danger");
  return `${advance.length ? `<div class="card-actions">${buttons(advance)}</div>` : ""}${danger.length ? `<div class="card-actions">${buttons(danger)}</div>` : ""}`;
}

function buyerNeedsReassign(o) {
  if (!Object.values(o.items || {}).some((x) => x.status === "approved"))
    return false;
  const buyerRole = o.type === "drug" ? "drugBuyer" : "testBuyer";
  const u = o.buyer && state.users?.[o.buyer];
  return !u || !u.active || !u.roles?.[buyerRole];
}
function pendingOrdersForBuyer(uid, types = ["drug", "test"]) {
  let orderCount = 0,
    itemCount = 0;
  for (const o of orders()) {
    if (o.buyer !== uid || !types.includes(o.type)) continue;
    const n = Object.values(o.items || {}).filter(
      (x) => x.status === "approved",
    ).length;
    if (n > 0) {
      orderCount++;
      itemCount += n;
    }
  }
  return { orderCount, itemCount };
}
function orderMatchesQuery(o, query) {
  if (!query) return true;
  const buyerName = state.users?.[o.buyer]?.name || "";
  return [
    o.id,
    o.applicantName,
    buyerName,
    ...Object.values(o.items || {}).flatMap((x) => [x.name, x.spec, x.vendor]),
  ].some((v) => String(v || "").toLowerCase().includes(query));
}
function buyerMetaRow(o, showReassign = false) {
  const needs = buyerNeedsReassign(o);
  const buyerName = state.users?.[o.buyer]?.name;
  if (!buyerName && !needs && !showReassign) return "";
  const reassign = showReassign ? reassignButton(o) : "";
  return `<div class="order-buyer-row"><span class="order-buyer-info"><span class="muted">采购人：${E(buyerName || "未指派")}</span>${needs ? '<span class="badge status-rejected">需改派</span>' : ""}</span>${reassign}</div>`;
}

function mine() {
  markMineSeen();
  const all = orders().filter((o) => o.applicant === session.id);
  const isOngoing = (o) =>
    Object.values(o.items || {}).some((x) =>
      ["pending", "approved"].includes(x.status),
    );
  const ongoing = all.filter(isOngoing);
  const ended = all.filter((o) => !isOngoing(o));
  const visible = mineTab === "ongoing" ? ongoing : ended;
  const renderOrder = (o) =>
    `<article class="${o.id === recentOrderId ? "card-highlight" : ""}">${orderHeader(o)}${buyerMetaRow(o, false)}${Object.values(
      o.items || {},
    )
      .map(
        (x) =>
          `<div class="item">${itemDetail(x, null, true, o.createdAt)}${renderItemActions(x, o, "mine")}</div>`,
      )
      .join("")}${
      Object.keys(o.extras || {}).length
        ? `<div class="finance-box">${Object.values(o.extras || {})
            .map(
              (p) =>
                `<div class="record-line"><span class="record-meta">附加费用：${E(p.reason)} ${p.revoked ? "（已撤销）" : ""}</span><span class="record-amt">${fmtMoney(p.amount)}</span></div>`,
            )
            .join("")}</div>`
        : ""
    }</article>`;
  if (recentOrderId) setTimeout(() => (recentOrderId = null), 1600);
  $("#app").innerHTML =
    `<h2>我的申请</h2><div class="segmented" role="group" aria-label="申请状态">${[
      ["ongoing", "进行中", ongoing.length],
      ["ended", "已结束", ended.length],
    ]
      .map(
        ([key, label, count]) =>
          `<button type="button" data-mine-tab="${key}" class="${mineTab === key ? "is-active" : ""}" aria-pressed="${mineTab === key}">${label} (${count})</button>`,
      )
      .join("")}</div>${all.length ? '<div class="filter-bar"><label class="filter-search"><span>搜索</span><input id="mine-query" type="search" placeholder="条目名称、规格、供应商或单号"></label></div>' : ""}<div id="mine-list"></div>`;
  const updateMine = () => {
    const query = ($("#mine-query")?.value || "").trim().toLowerCase();
    const filtered = visible.filter((o) => orderMatchesQuery(o, query));
    $("#mine-list").innerHTML = filtered.length
      ? filtered.map(renderOrder).join("")
      : `<div class="empty-state"><p>${query ? "没有找到符合条件的申请" : mineTab === "ongoing" ? "暂无进行中的申请" : "暂无已结束的申请"}</p>${all.length || query ? "" : '<button data-goto="new">去申请</button>'}</div>`;
    const gotoBtn = $('[data-goto="new"]');
    if (gotoBtn) gotoBtn.onclick = () => goPage("new");
  };
  if ($("#mine-query")) {
    $("#mine-query").value = filterMemory.mine.query || "";
    $("#mine-query").addEventListener("input", updateMine);
    $("#mine-query").addEventListener("change", updateMine);
  }
  updateMine();
  document.querySelectorAll("[data-mine-tab]").forEach((button) => {
    button.onclick = () => {
      mineTab = button.dataset.mineTab;
      mine();
    };
  });
}

function approve() {
  let list = orders().filter((o) =>
    Object.values(o.items || {}).some((x) => x.status === "pending"),
  );
  const pendingItems = list.reduce(
    (sum, o) =>
      sum +
      Object.values(o.items || {}).filter((x) => x.status === "pending").length,
    0,
  );
  $("#app").innerHTML =
    `<div class="page-heading"><h2>审批待办</h2><span class="heading-summary">待审批 ${list.length} 单 · ${pendingItems} 项</span></div>${
      list.length
        ? list
            .map((o) => {
              const buyers = Object.entries(state.users || {}).filter(
                ([, u]) =>
                  u.active &&
                  u.roles?.[o.type === "drug" ? "drugBuyer" : "testBuyer"],
              );
              return `<article>${orderHeader(o)}<form class="review" data-o="${E(o.id)}" data-rev="${E(o.revision)}">${Object.values(
                o.items || {},
              )
                .filter((x) => x.status === "pending")
                .map(
                  (x) =>
                    `<div class="item" data-item="${E(x.id)}">${itemDetail(x)}<select class="sr-select" name="decision" required><option value="">选择审批结果</option><option value="approved">通过</option><option value="rejected">驳回</option></select><div class="decision-group" role="group" aria-label="审批结果"><button type="button" class="decision-btn" data-pick="approved">通过</button><button type="button" class="decision-btn" data-pick="rejected">驳回</button></div><div class="reason-field" hidden>${field("reason", "驳回理由", "", false)}</div></div>`,
                )
                .join(
                  "",
                )}<div class="item"><label style="margin:0"><span>指派采购人（有通过条目时必选）</span><select class="sr-select" name="buyer"><option value="">请选择</option>${buyers
                .map(
                  ([i, u]) => `<option value="${E(i)}">${E(u.name)}</option>`,
                )
                .join(
                  "",
                )}</select></label><div class="buyer-chips">${buyers.length ? buyers.map(([i, u]) => `<button type="button" class="pill-btn" data-pick-buyer="${E(i)}">${E(u.name)}</button>`).join("") : '<span class="muted">暂无可用采购人，请先在人员管理中分配</span>'}</div></div><div class="card-actions"><button type="button" class="secondary btn-sm approve-all">全部通过</button><span class="spacer"></span><button type="submit" class="submit-review" disabled>确认审批</button></div></form></article>`;
            })
            .join("")
        : `<div class="empty-state"><p>暂无待审批申请，所有申请都已处理</p></div>`
    }`;
  document.querySelectorAll(".review").forEach((f) => {
    const buyerSelect = f.elements.buyer;
    const submitBtn = f.querySelector(".submit-review");
    const itemNodes = [...f.querySelectorAll("[data-item]")];
    const syncSubmitBtn = () => {
      const decided = itemNodes.filter((el) =>
        ["approved", "rejected"].includes(
          el.querySelector('[name="decision"]')?.value,
        ),
      ).length;
      submitBtn.disabled = decided < itemNodes.length;
      submitBtn.textContent =
        decided > 0 ? `确认审批 (${decided})` : "确认审批";
    };
    const syncBuyerChips = () => {
      f.querySelectorAll("[data-pick-buyer]").forEach((btn) => {
        btn.classList.toggle(
          "is-active",
          btn.dataset.pickBuyer === buyerSelect.value,
        );
      });
    };
    if (buyerSelect.options.length === 2) buyerSelect.selectedIndex = 1;
    syncBuyerChips();
    syncSubmitBtn();
    f.querySelectorAll("[data-pick-buyer]").forEach((btn) => {
      btn.onclick = () => {
        buyerSelect.value = btn.dataset.pickBuyer;
        buyerSelect.dispatchEvent(new Event("change", { bubbles: true }));
        syncBuyerChips();
      };
    });
    itemNodes.forEach((el) => {
      const dec = el.querySelector('[name="decision"]');
      const box = el.querySelector(".reason-field");
      const syncDecision = () => {
        const v = dec.value;
        el.querySelectorAll("[data-pick]").forEach((btn) => {
          btn.classList.toggle(
            "is-approved",
            v === "approved" && btn.dataset.pick === "approved",
          );
          btn.classList.toggle(
            "is-rejected",
            v === "rejected" && btn.dataset.pick === "rejected",
          );
        });
        const isRej = v === "rejected";
        box.hidden = !isRej;
        if (!isRej) el.querySelector('[name="reason"]').value = "";
        syncSubmitBtn();
      };
      dec.addEventListener("change", syncDecision);
      dec.addEventListener("input", syncDecision);
      el.querySelectorAll("[data-pick]").forEach((btn) => {
        btn.onclick = () => {
          dec.value = btn.dataset.pick;
          dec.dispatchEvent(new Event("change", { bubbles: true }));
          if (btn.dataset.pick === "rejected")
            el.querySelector('[name="reason"]').focus();
        };
      });
    });
    f.querySelector(".approve-all").onclick = () => {
      f.querySelectorAll('[name="decision"]').forEach((select) => {
        select.value = "approved";
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    };
    f.onsubmit = async (e) => {
      e.preventDefault();
      const decisions = [...f.querySelectorAll("[data-item]")].map((el) => ({
        id: el.dataset.item,
        status: val("decision", el),
        reason: val("reason", el),
      }));
      if (
        !decisions.length ||
        decisions.some((d) => !["approved", "rejected"].includes(d.status))
      )
        return toast("请先为所有条目选择通过或驳回", true);
      if (decisions.some((d) => d.status === "rejected" && !d.reason))
        return toast("驳回须填写理由", true);
      const hasApproved = decisions.some((d) => d.status === "approved");
      const buyer = hasApproved ? val("buyer", f) : "";
      if (hasApproved && !buyer) return toast("请选择采购人", true);
      const summary = `<ul class="review-summary">${decisions.map((d, i) => `<li><strong>${d.status === "approved" ? "通过" : "驳回"}</strong> ${E(itemNodes[i].querySelector("b").textContent)}${d.reason ? `<div class="muted">${E(d.reason)}</div>` : ""}</li>`).join("")}</ul>${buyer ? `<p>指派采购人：${E(state.users?.[buyer]?.name || "未知")}</p>` : ""}`;
      if (
        !(await modalForm({
          title: "确认整单审批",
          description: "提交后审批结果不可更改。",
          fields: summary,
          submit: "确认审批",
        }))
      )
        return;
      handle(
        change((root) => {
          authorize(root, "approver");
          let o = root.orders[f.dataset.o];
          if (!o || o.revision !== +f.dataset.rev)
            throw Error("申请内容已变化，请重新查看");
          if (
            buyer &&
            (!root.users[buyer]?.active ||
              !root.users[buyer]?.roles?.[
                o.type === "drug" ? "drugBuyer" : "testBuyer"
              ])
          )
            throw Error("采购人已停用或角色已变更");
          for (const d of decisions) {
            let x = o.items[d.id];
            if (x.status !== "pending") throw Error("申请状态已变化");
            x.status = d.status;
            x.reviewNote = d.reason;
            x.reviewedAt = Date.now();
          }
          o.buyer = buyer;
          o.revision++;
          log(
            root,
            "business",
            "审批申请",
            JSON.stringify({
              单号: o.id,
              采购人: root.users[buyer]?.name || "无",
              结果: decisions.map((d) => ({
                条目: o.items[d.id].name,
                结果: statuses[d.status],
                原因: d.reason,
              })),
            }),
          );
        }, submitBtn).then(() => toast("已完成审批")),
      );
    };
  });
}

function reassignButton(o) {
  return role("approver") &&
    Object.values(o.items || {}).some((x) => x.status === "approved")
    ? `<button class="ghost btn-sm" data-act="reassign" data-o="${E(o.id)}">改派采购人</button>`
    : "";
}
function buy() {
  let all = orders()
    .filter((o) => o.buyer === session.id || role("admin"))
    .filter((o) =>
      Object.values(o.items || {}).some((x) =>
        ["approved", "done", "cancelled"].includes(x.status),
      ),
    );
  const waiting = all.reduce(
    (sum, o) =>
      sum +
      Object.values(o.items || {}).filter((x) => x.status === "approved")
        .length,
    0,
  );
  const completed = all.reduce(
    (sum, o) =>
      sum +
      Object.values(o.items || {}).filter((x) => x.status === "done").length,
    0,
  );
  const visibleStatuses =
    buyTab === "pending" ? ["approved"] : ["done", "cancelled"];
  const list = all.filter((o) =>
    Object.values(o.items || {}).some((x) =>
      visibleStatuses.includes(x.status),
    ),
  );
  $("#app").innerHTML =
    `<div class="page-heading"><h2>采购与送测</h2><span class="heading-summary">待处理 ${waiting} · 已完成 ${completed}</span></div><div class="segmented" role="group" aria-label="采购状态"><button type="button" data-buy-tab="pending" class="${buyTab === "pending" ? "is-active" : ""}" aria-pressed="${buyTab === "pending"}">待处理 (${waiting})</button><button type="button" data-buy-tab="completed" class="${buyTab === "completed" ? "is-active" : ""}" aria-pressed="${buyTab === "completed"}">已完成与已取消</button></div>${all.length ? '<div class="filter-bar"><label class="filter-search"><span>搜索</span><input id="buy-query" type="search" placeholder="申请人、条目、供应商或单号"></label></div>' : ""}<div id="buy-list"></div>`;
  const updateBuy = () => {
    const query = ($("#buy-query")?.value || "").trim().toLowerCase();
    const filtered = list.filter((o) => orderMatchesQuery(o, query));
    $("#buy-list").innerHTML = filtered.length
      ? filtered
          .map(
            (o) =>
              `<article>${orderHeader(o)}${buyerMetaRow(o, true)}${Object.values(
                o.items || {},
              )
                .filter((x) => visibleStatuses.includes(x.status))
                .map(
                  (x) =>
                    `<div class="item">${itemDetail(x, o.id)}${renderItemActions(x, o, "buy")}</div>`,
                )
                .join(
                  "",
                )}<div class="item"><div class="finance-box"><div class="record-line"><b style="font-size:13px">附加费用</b><button class="ghost btn-sm" data-act="extra" data-o="${E(o.id)}">+ 添加</button></div>${
                Object.entries(o.extras || {})
                  .map(
                    ([k, p]) =>
                      `<div class="record-line"><span class="record-meta">${E(p.day)} ${E(p.reason)} ${p.revoked ? "（已撤销）" : ""}</span><span class="record-amt">${fmtMoney(p.amount)}</span>${p.revoked ? "" : `<span class="record-actions"><button class="ghost" data-act="revoke" data-o="${E(o.id)}" data-i="${E(k)}">撤销</button></span>`}</div>`,
                  )
                  .join("") || '<div class="muted">暂无附加费用</div>'
              }</div></div></article>`,
          )
          .join("")
      : `<div class="empty-state"><p>${query ? "没有找到符合条件的采购单" : buyTab === "pending" ? "暂无待处理的采购单" : "暂无已完成或已取消的记录"}</p></div>`;
  };
  if ($("#buy-query")) {
    $("#buy-query").value = filterMemory.buy.query || "";
    $("#buy-query").addEventListener("input", updateBuy);
    $("#buy-query").addEventListener("change", updateBuy);
  }
  updateBuy();
  document.querySelectorAll("[data-buy-tab]").forEach(
    (button) =>
      (button.onclick = () => {
        buyTab = button.dataset.buyTab;
        editing = false;
        render();
      }),
  );
}

function validDay(d) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(d) ||
    Number.isNaN(Date.parse(d)) ||
    new Date(d).toISOString().slice(0, 10) !== d
  )
    throw Error("日期格式应为 YYYY-MM-DD");
  return d;
}

async function action(a, oid, iid, rid) {
  const o = state.orders?.[oid],
    x = o?.items?.[iid];
  if (!o) throw Error("申请不存在");
  if (a === "reassign") {
    if (!role("approver")) throw Error("审批人权限已失效");
    const buyerRole = o.type === "drug" ? "drugBuyer" : "testBuyer";
    const candidates = Object.entries(state.users || {}).filter(
      ([, u]) => u.active && u.roles?.[buyerRole],
    );
    const fields = `<label><span>新采购人</span><select name="buyer" required><option value="">请选择</option>${candidates.map(([uid, u]) => `<option value="${E(uid)}" ${uid === o.buyer ? "selected" : ""}>${E(u.name)}</option>`).join("")}</select></label>`;
    const values = await modalForm({
      title: "改派采购人",
      description: "该单全部待处理条目将交由新采购人办理。",
      fields,
      submit: "确认改派",
    });
    if (!values || values.buyer === o.buyer) return false;
    await change((root) => {
      authorize(root, "approver");
      const order = root.orders?.[oid];
      if (
        !order ||
        order.revision !== o.revision ||
        order.buyer !== o.buyer ||
        !Object.values(order.items || {}).some(
          (item) => item.status === "approved",
        )
      )
        throw Error("申请状态已变化，请重新查看");
      const next = root.users?.[values.buyer];
      if (!next?.active || !next.roles?.[buyerRole])
        throw Error("采购人已停用或角色已变更");
      const previous = root.users?.[order.buyer]?.name || "未指派";
      order.buyer = values.buyer;
      order.revision = (order.revision || 0) + 1;
      log(
        root,
        "business",
        "改派采购人",
        JSON.stringify({ 单号: oid, 原采购人: previous, 新采购人: next.name }),
      );
    });
    toast(`已改派给 ${state.users?.[values.buyer]?.name || "新采购人"}`);
    return false;
  }
  if (a === "copy") {
    draftType = o.type;
    draft = [{ ...x }];
    saveDraft(false);
    goPage("new");
    toast("已复制到申请表单");
    return false;
  }
  if (a === "edit") {
    const values = await modalForm({
      title: `修改 ${x.name}`,
      fields:
        field("name", "名称", x.name) +
        field("spec", "规格或测试要求", x.spec) +
        field("quantity", "数量", x.quantity) +
        field("vendor", "供应商或机构", x.vendor) +
        field("note", "补充说明", x.note || "", false),
      submit: "保存修改",
    });
    if (!values) return false;
    const { name, spec, quantity, vendor, note } = values;
    await change((root) => {
      authorize(root, "applicant", oid);
      let y = root.orders[oid].items[iid];
      if (y.status !== "pending" || root.orders[oid].revision !== o.revision)
        throw Error("申请已变化，请重试");
      Object.assign(y, { name, spec, quantity, vendor, note });
      root.orders[oid].revision++;
      log(
        root,
        "business",
        "修改申请",
        JSON.stringify({
          单号: oid,
          条目: x.name,
          修改前: {
            名称: x.name,
            规格: x.spec,
            数量: x.quantity,
            供应商: x.vendor,
            说明: x.note,
          },
          修改后: {
            名称: name,
            规格: spec,
            数量: quantity,
            供应商: vendor,
            说明: note,
          },
        }),
      );
    });
    toast(`已更新 ${name}`);
    return false;
  }
  if (a === "withdraw") {
    if (
      !(await confirmDialog(
        `撤回 ${x.name}？`,
        "撤回后该条目将不再进入审批，记录会保留在历史中。",
        "",
        "撤回",
      ))
    )
      return false;
    await change((root) => {
      authorize(root, "applicant", oid);
      let y = root.orders[oid].items[iid];
      if (y.status !== "pending") throw Error("条目已审批，无法撤回");
      y.status = "withdrawn";
      root.orders[oid].revision++;
      log(
        root,
        "business",
        "撤回条目",
        JSON.stringify({ 单号: oid, 条目: y.name, 条目编号: iid }),
      );
    });
    toast(`已撤回 ${x.name}`);
    return false;
  }
  if (a === "removepayment" || a === "removerefund") {
    const key = a === "removepayment" ? "payments" : "refunds";
    const result = await confirmDialog(
      key === "payments" ? "撤销出账记录？" : "撤销退款记录？",
      "撤销后支出统计将随之调整。",
      "撤销原因",
      "撤销",
    );
    if (!result) return false;
    const reason = result.reason;
    await change((root) => {
      authorize(root, "buyer", oid);
      const item = root.orders[oid].items[iid],
        record = item?.[key]?.[rid];
      if (!record) throw Error("记录不存在");
      if (item.status === "cancelled")
        throw Error("已取消条目不可修改账务");
      const before = { ...record };
      if (
        key === "payments" &&
        item.status === "done" &&
        Object.keys(item.payments || {}).length <= 1
      )
        throw Error("已办结条目至少保留一笔出账");
      delete item[key][rid];
      const paid = Object.values(item.payments || {}).reduce(
          (sum, p) => sum + p.amount,
          0,
        ),
        refunded = Object.values(item.refunds || {}).reduce(
          (sum, p) => sum + p.amount,
          0,
        );
      if (refunded > paid) throw Error("撤销后退款不能超过出账总额");
      log(
        root,
        "business",
        "撤销" + (key === "payments" ? "出账" : "退款"),
        JSON.stringify({
          单号: oid,
          条目: item.name,
          金额: money(before.amount),
          日期: before.day,
          原因: reason,
          原退款原因: before.reason || "",
        }),
      );
    });
    toast(key === "payments" ? "已撤销出账记录" : "已撤销退款记录");
    return false;
  }
  if (a === "editpayment" || a === "editrefund") {
    const key = a === "editpayment" ? "payments" : "refunds",
      old = x?.[key]?.[rid];
    if (!old) throw Error("记录不存在");
    const values = await modalForm({
      title: a === "editpayment" ? "修改出账" : "修改退款",
      fields:
        moneyField("amount", "金额（元）", money(old.amount)) +
        dayField("day", "日期", old.day) +
        (a === "editrefund" ? field("reason", "退款原因", old.reason) : ""),
      submit: "保存修改",
    });
    if (!values) return false;
    const amount = cents(values.amount),
      day = validDay(values.day),
      reason = values.reason || "";
    await change((root) => {
      authorize(root, "buyer", oid);
      const order = root.orders[oid],
        item = order?.items?.[iid],
        record = item?.[key]?.[rid];
      if (!record || JSON.stringify(record) !== JSON.stringify(old))
        throw Error("记录已变化，请重新查看后修改");
      if (item.status === "cancelled")
        throw Error("已取消条目不可修改账务");
      const before = { ...record };
      record.amount = amount;
      record.day = day;
      if (key === "refunds") record.reason = reason;
      const paid = Object.values(item.payments || {}).reduce(
          (sum, p) => sum + p.amount,
          0,
        ),
        refunded = Object.values(item.refunds || {}).reduce(
          (sum, p) => sum + p.amount,
          0,
        );
      if (refunded > paid) throw Error("累计退款不能超过出账总额");
      log(
        root,
        "business",
        "修改" + (key === "payments" ? "出账" : "退款"),
        JSON.stringify({
          单号: oid,
          条目: item.name,
          修改前: {
            金额: money(before.amount),
            日期: before.day,
            原因: before.reason || "",
          },
          修改后: {
            金额: money(record.amount),
            日期: record.day,
            原因: record.reason || "",
          },
        }),
      );
    });
    toast(a === "editpayment" ? "已更新出账" : "已更新退款");
    return false;
  }
  if (a === "payment" || a === "refund" || a === "extra") {
    const titles = {
      payment: `记录出账 · ${x?.name || ""}`,
      refund: `记录退款 · ${x?.name || ""}`,
      extra: "添加附加费用",
    };
    const values = await modalForm({
      title: titles[a],
      fields:
        moneyField("amount", "金额（元）", "") +
        dayField("day", a === "refund" ? "退款入账日期" : "出账日期", today()) +
        (a === "payment"
          ? `<label class="check-option"><input type="checkbox" name="finishNow"><span>同时办结此条目</span></label>`
          : field("reason", a === "refund" ? "退款原因" : "费用说明")),
      submit:
        a === "payment" ? "记录出账" : a === "refund" ? "记录退款" : "添加费用",
    });
    if (!values) return false;
    const amount = cents(values.amount),
      day = validDay(values.day),
      reason = values.reason || "",
      finishNow = !!values.finishNow;
    await change((root) => {
      authorize(root, "buyer", oid);
      let order = root.orders[oid],
        item = order.items?.[iid];
      // `owner` is the buyer the order was assigned to when the record was booked, so
      // spend stays attributed to that person even after a reassignment, while `by`
      // only records who typed it in (e.g. an admin booking on someone's behalf).
      const owner = order.buyer || "",
        ownerName = root.users?.[owner]?.name || "";
      if (a === "extra") {
        order.extras ??= {};
        order.extras[id()] = {
          amount,
          day,
          reason,
          owner,
          ownerName,
          by: session.id,
          byName: session.name,
        };
      } else if (a === "payment") {
        if (item.status !== "approved") throw Error("条目状态已变化");
        item.payments ??= {};
        item.payments[id()] = {
          amount,
          day,
          owner,
          ownerName,
          by: session.id,
          byName: session.name,
        };
        if (finishNow) {
          item.status = "done";
          item.doneAt = Date.now();
        }
      } else {
        if (!["approved", "done"].includes(item.status))
          throw Error("仅待采购或已办结条目可记录退款");
        if (!Object.keys(item.payments || {}).length)
          throw Error("该条目尚无出账记录，无法退款");
        let paid = Object.values(item.payments || {}).reduce(
            (s, p) => s + p.amount,
            0,
          ),
          ref = Object.values(item.refunds || {}).reduce(
            (s, p) => s + p.amount,
            0,
          );
        if (ref + amount > paid) throw Error("退款不能超过出账总额");
        item.refunds ??= {};
        item.refunds[id()] = {
          amount,
          day,
          reason,
          owner,
          ownerName,
          by: session.id,
          byName: session.name,
        };
      }
      log(
        root,
        "business",
        { payment: "记录出账", refund: "记录退款", extra: "记录附加费用" }[a],
        JSON.stringify({
          单号: oid,
          条目: item?.name || "附加费用",
          金额: money(amount),
          日期: day,
          原因: reason,
        }),
      );
      if (a === "payment" && finishNow) {
        log(
          root,
          "business",
          "办结",
          JSON.stringify({
            单号: oid,
            条目: item.name,
            出账总额: money(
              Object.values(item.payments || {}).reduce(
                (sum, p) => sum + p.amount,
                0,
              ),
            ),
          }),
        );
      }
    });
    toast(
      a === "payment"
        ? finishNow
          ? `已出账并办结 ${x.name}`
          : `已记录出账 ${fmtMoney(amount)}`
        : a === "refund"
          ? `已记录退款 ${fmtMoney(amount)}`
          : "已添加附加费用",
    );
    return false;
  }
  if (a === "buyinfo") {
    const values = await modalForm({
      title: `采购信息 · ${x.name}`,
      fields:
        field("vendor", "实际供应商或送测机构", x.vendor) +
        field("buyNote", "采购备注", x.buyNote || "", false) +
        field("attachment", "附件链接", x.attachment || "", false),
      submit: "保存信息",
    });
    if (!values) return false;
    const { vendor, buyNote, attachment } = values;
    const original = {
      vendor: x.vendor,
      buyNote: x.buyNote || "",
      attachment: x.attachment || "",
    };
    await change((root) => {
      authorize(root, "buyer", oid);
      let y = root.orders[oid].items[iid],
        before = {
          vendor: y.vendor,
          buyNote: y.buyNote || "",
          attachment: y.attachment || "",
        };
      if (JSON.stringify(before) !== JSON.stringify(original))
        throw Error("采购信息已变化，请重新查看后修改");
      Object.assign(y, { vendor, buyNote, attachment });
      log(
        root,
        "business",
        "修改采购信息",
        JSON.stringify({
          单号: oid,
          条目: y.name,
          修改前: {
            供应商: before.vendor,
            备注: before.buyNote,
            附件: before.attachment,
          },
          修改后: { 供应商: vendor, 备注: buyNote, 附件: attachment },
        }),
      );
    });
    toast(`已更新采购信息`);
    return false;
  }
  if (a === "done") {
    if (
      !(await modalForm({
        title: `办结 ${x.name}？`,
        description: "办结后不能再记录新出账，只能记录退款。",
        submit: "办结",
      }))
    )
      return false;
    await change((root) => {
      authorize(root, "buyer", oid);
      let y = root.orders[oid].items[iid];
      if (y.status !== "approved" || !Object.keys(y.payments || {}).length)
        throw Error("请先记录至少一笔出账");
      y.status = "done";
      y.doneAt = Date.now();
      log(
        root,
        "business",
        "办结",
        JSON.stringify({
          单号: oid,
          条目: y.name,
          出账总额: money(
            Object.values(y.payments || {}).reduce(
              (sum, p) => sum + p.amount,
              0,
            ),
          ),
        }),
      );
    });
    toast(`已办结 ${x.name}`);
    return false;
  }
  if (a === "cancel") {
    const result = await confirmDialog(
      `取消采购 ${x.name}？`,
      "取消后该条目将结束并保留在历史记录中。",
      "取消原因",
      "取消采购",
    );
    if (!result) return false;
    const reason = result.reason;
    await change((root) => {
      authorize(root, "buyer", oid);
      let y = root.orders[oid].items[iid];
      if (y.status !== "approved") throw Error("条目状态已变化");
      if (itemNet(y) > 0) throw Error("尚有未冲平的出账记录，请先处理账务");
      y.status = "cancelled";
      y.cancelNote = reason;
      log(
        root,
        "business",
        "取消采购",
        JSON.stringify({ 单号: oid, 条目: y.name, 原因: reason }),
      );
    });
    toast(`已取消采购 ${x.name}`);
    return false;
  }
  if (a === "revoke") {
    const result = await confirmDialog(
      "撤销附加费用？",
      "撤销后将从原出账月份的统计中移除。",
      "撤销原因",
      "撤销",
    );
    if (!result) return false;
    const reason = result.reason;
    await change((root) => {
      authorize(root, "buyer", oid);
      let p = root.orders[oid].extras[iid];
      if (p.revoked) throw Error("费用已撤销");
      p.revoked = true;
      p.revokeReason = reason;
      log(
        root,
        "business",
        "撤销附加费用",
        JSON.stringify({
          单号: oid,
          费用: p.reason,
          金额: money(p.amount),
          原因: reason,
        }),
      );
    });
    toast("已撤销附加费用");
    return false;
  }
}

function shiftMonth(ym, delta) {
  if (ym && ym.length === 4) return String(Number(ym) + delta);
  const base = ym || today().slice(0, 7);
  const [y, m] = base.split("-").map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
function formatMonthLabel(ym) {
  if (!ym) return "全部时间";
  if (ym.length === 4) return `${ym} 年全年`;
  const [y, m] = ym.split("-");
  return `${y} 年 ${Number(m)} 月`;
}

function stats() {
  let rows = [];
  // Records keep the buyer the order was assigned to when booked, so neither a later
  // reassignment nor an admin booking on someone's behalf moves historical spend.
  // Records written before `owner` existed fall back to the operator snapshot, then
  // to the order buyer.
  const recordOwner = (record, o) => ({
    id: record.owner || record.by || o.buyer || "",
    name:
      record.ownerName ||
      record.byName ||
      state.users?.[o.buyer]?.name ||
      "",
  });
  for (const o of orders()) {
    for (const x of Object.values(o.items || {})) {
      for (const p of Object.values(x.payments || {})) {
        const who = recordOwner(p, o);
        rows.push({
          day: p.day,
          type: o.type,
          person: o.applicantName,
          name: x.name,
          order: o.id,
          kind: "出账",
          amount: p.amount,
          spec: x.spec,
          quantity: x.quantity,
          vendor: x.vendor,
          buyerId: who.id,
          buyer: who.name,
          bookedBy: p.byName || "",
          note: x.buyNote || "",
        });
      }
      for (const p of Object.values(x.refunds || {})) {
        const who = recordOwner(p, o);
        rows.push({
          day: p.day,
          type: o.type,
          person: o.applicantName,
          name: x.name,
          order: o.id,
          kind: "退款",
          amount: -p.amount,
          spec: x.spec,
          quantity: x.quantity,
          vendor: x.vendor,
          buyerId: who.id,
          buyer: who.name,
          bookedBy: p.byName || "",
          note: p.reason || "",
        });
      }
    }
    for (const p of Object.values(o.extras || {}))
      if (!p.revoked) {
        const who = recordOwner(p, o);
        rows.push({
          day: p.day,
          type: o.type,
          person: o.applicantName,
          name: p.reason,
          order: o.id,
          kind: "附加费用",
          amount: p.amount,
          spec: "",
          quantity: "",
          vendor: "",
          buyerId: who.id,
          buyer: who.name,
          bookedBy: p.byName || "",
          note: "",
        });
      }
  }
  rows = rows.filter((r) => role("approver") || r.buyerId === session.id);
  let month = window.statMonth ?? today().slice(0, 7),
    type = window.statType || "",
    person = window.statPerson || "";
  let currentFiltered = [];
  $("#app").innerHTML =
    `${subHeader("支出统计", '<button class="secondary btn-sm" id="csv">导出 CSV</button>')}<div id="stats-body"></div><p class="download-hint">如微信内无法下载 CSV，请点右上角在浏览器中打开</p>`;
  const updateStats = () => {
    window.statMonth = month;
    window.statType = type;
    window.statPerson = person;
    currentFiltered = rows
      .filter(
        (r) =>
          (!month || r.day.startsWith(month)) &&
          (!type || r.type === type) &&
          (!person || r.person === person),
      )
      .sort((a, b) => b.day.localeCompare(a.day));
    const totalOut = currentFiltered
      .filter((r) => r.amount > 0)
      .reduce((s, r) => s + r.amount, 0);
    const totalRef = currentFiltered
      .filter((r) => r.amount < 0)
      .reduce((s, r) => s + Math.abs(r.amount), 0);
    const net = totalOut - totalRef;
    const renderBars = (keyFn, title, clickable = false) => {
      const totals = Object.create(null);
      for (const r of currentFiltered) {
        const k = keyFn(r);
        totals[k] = (totals[k] || 0) + r.amount;
      }
      const entries = Object.entries(totals).sort((a, b) => b[1] - a[1]);
      const maxVal = Math.max(1, ...entries.map(([, v]) => Math.abs(v)));
      return `<div class="card"><h3 style="margin-bottom:10px">${title}${clickable && person ? ` <button type="button" class="ghost btn-sm" id="clear-person">清除：${E(person)}</button>` : ""}</h3>${
        entries.length
          ? entries
              .map(([k, v]) => {
                const pct = Math.max(
                  4,
                  Math.round((Math.abs(v) / maxVal) * 100),
                );
                return `<div class="bar-row ${clickable && person === k ? "is-selected" : ""}" ${clickable ? `data-pick-person="${E(k)}"` : ""}><span class="bar-name">${E(k)}</span><div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div><span class="bar-val">${fmtMoney(v)}</span></div>`;
              })
              .join("")
          : '<div class="muted">暂无数据</div>'
      }</div>`;
    };
    const byDay = {};
    for (const r of currentFiltered) {
      byDay[r.day] ??= [];
      byDay[r.day].push(r);
    }
    $("#stats-body").innerHTML =
      `<div class="card stats-hero"><div class="month-stepper"><button type="button" class="secondary" id="prev-month" aria-label="${month.length === 4 ? "上一年" : "上个月"}">${icon("back")}</button><button type="button" class="ghost month-label" id="pick-month" aria-label="选择月份">${formatMonthLabel(month)}</button><button type="button" class="secondary" id="next-month" aria-label="${month.length === 4 ? "下一年" : "下个月"}">${icon("arrow")}</button></div><div class="chip-group" style="justify-content:center;margin-bottom:10px"><button type="button" class="pill-btn ${month === today().slice(0, 7) ? "is-active" : ""}" data-quick-month="${today().slice(0, 7)}">本月</button><button type="button" class="pill-btn ${month === today().slice(0, 4) ? "is-active" : ""}" data-quick-month="${today().slice(0, 4)}">本年</button><button type="button" class="pill-btn ${month === "" ? "is-active" : ""}" data-quick-month="">全部</button></div><div class="muted">净支出</div><div class="stats-display">${fmtMoney(net)}</div><div class="stats-sub">出账 ${fmtMoney(totalOut)}${totalRef ? ` · 退款 <span class="is-refund">${fmtMoney(-totalRef)}</span>` : ""} · 共 ${currentFiltered.length} 笔</div></div><div class="stats-chips"><div class="chip-group"><button type="button" class="pill-btn ${type === "" ? "is-active" : ""}" data-stat-type="">全部</button><button type="button" class="pill-btn ${type === "drug" ? "is-active" : ""}" data-stat-type="drug">药品采购</button><button type="button" class="pill-btn ${type === "test" ? "is-active" : ""}" data-stat-type="test">送外测试</button></div></div>${renderBars((r) => (r.type === "drug" ? "药品采购" : "送外测试"), "按类型")}${renderBars((r) => r.person, "按申请人（点击可筛选）", true)}${
        Object.keys(byDay).length
          ? Object.entries(byDay)
              .map(([d, items]) => {
                const sub = items.reduce((s, r) => s + r.amount, 0);
                return `<div class="date-group-title">${E(d)} · 小计 ${fmtMoney(sub)}</div><div class="card">${items
                  .map(
                    (r) =>
                      `<div class="record-line"><div><div style="font-weight:500">${E(r.name)} <span class="muted">· ${E(r.person)}</span></div><div class="muted">${E(r.kind)} · ${E(r.order)} ${E(r.note)}</div></div><span class="record-amt ${r.amount < 0 ? "is-refund" : ""}">${fmtMoney(r.amount)}</span></div>`,
                  )
                  .join("")}</div>`;
              })
              .join("")
          : '<div class="empty-state">当前条件下暂无收支记录</div>'
      }`;
    $("#pick-month").onclick = async () => {
      const [year, selectedMonth] = (month || today()).split("-");
      const fields =
        field("year", "年份", year, true, "number", 'max="9999"') +
        `<label><span>月份</span><select name="month">${Array.from(
          { length: 12 },
          (_, i) => {
            const value = String(i + 1).padStart(2, "0");
            return `<option value="${value}" ${value === (selectedMonth || today().slice(5, 7)) ? "selected" : ""}>${i + 1} 月</option>`;
          },
        ).join("")}</select></label>`;
      const values = await modalForm({
        title: "选择月份",
        fields,
        submit: "应用",
        readOnly: true,
      });
      if (!values) return;
      if (!/^\d{4}$/.test(values.year) || +values.year < 1000)
        return toast("请输入四位年份", true);
      month = `${values.year}-${values.month}`;
      updateStats();
    };
    $("#prev-month").onclick = () => {
      month = shiftMonth(month, -1);
      updateStats();
    };
    $("#next-month").onclick = () => {
      month = shiftMonth(month, 1);
      updateStats();
    };
    document.querySelectorAll("[data-quick-month]").forEach((btn) => {
      btn.onclick = () => {
        month = btn.dataset.quickMonth;
        updateStats();
      };
    });
    document.querySelectorAll("[data-stat-type]").forEach((btn) => {
      btn.onclick = () => {
        type = btn.dataset.statType;
        updateStats();
      };
    });
    document.querySelectorAll("[data-pick-person]").forEach((el) => {
      el.onclick = () => {
        person = person === el.dataset.pickPerson ? "" : el.dataset.pickPerson;
        updateStats();
      };
    });
    const clearBtn = $("#clear-person");
    if (clearBtn)
      clearBtn.onclick = () => {
        person = "";
        updateStats();
      };
  };
  updateStats();
  $("#csv").onclick = () => {
    const csvRows = [
      [
        "日期",
        "收支类型",
        "申请类型",
        "申请人",
        "单号",
        "条目或费用",
        "规格或要求",
        "数量",
        "供应商或机构",
        "采购人",
        "金额（元）",
        "记账人",
        "备注",
      ],
      ...currentFiltered.map((r) => [
        r.day,
        r.kind,
        r.type === "drug" ? "药品采购" : "送外测试",
        r.person,
        r.order,
        r.name,
        r.spec,
        r.quantity,
        r.vendor,
        r.buyer,
        money(r.amount),
        r.bookedBy,
        r.note,
      ]),
    ];
    const csv = csvRows
      .map((row) =>
        row
          .map((v) => {
            let t = String(v);
            // Amounts are plain numbers such as -100.00; only real text needs the
            // formula-injection guard.
            if (
              typeof v === "string" &&
              /^[=+\-@\t\r]/.test(t) &&
              !/^-?\d+(\.\d+)?$/.test(t)
            )
              t = "'" + t;
            return '"' + t.replace(/"/g, '""') + '"';
          })
          .join(","),
      )
      .join("\r\n");
    download("\ufeff" + csv, "采购统计.csv", "text/csv");
  };
}
function download(content, name, type = "application/json") {
  let url = URL.createObjectURL(new Blob([content], { type }));
  let a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function history() {
  const list = orders();
  $("#app").innerHTML =
    `${subHeader("全部申请")}<div class="filter-bar"><label><span>状态</span><select id="history-status"><option value="">全部状态</option>${Object.entries(
      statuses,
    )
      .map(([key, label]) => `<option value="${key}">${label}</option>`)
      .join(
        "",
      )}</select></label><label><span>类型</span><select id="history-type"><option value="">全部类型</option><option value="drug">药品采购</option><option value="test">送外测试</option></select></label><label class="filter-search"><span>关键词</span><input id="history-query" type="search" placeholder="申请人、条目或单号"></label></div><div id="history-list"></div>`;
  const update = () => {
    const status = $("#history-status").value,
      type = $("#history-type").value,
      query = $("#history-query").value.trim().toLowerCase();
    const filtered = list.filter(
      (o) =>
        (!type || o.type === type) &&
        (!status ||
          Object.values(o.items || {}).some((x) => x.status === status)) &&
        (!query ||
          [
            o.id,
            o.applicantName,
            ...Object.values(o.items || {}).flatMap((x) => [
              x.name,
              x.spec,
              x.vendor,
            ]),
          ].some((v) =>
            String(v || "")
              .toLowerCase()
              .includes(query),
          )),
    );
    $("#history-list").innerHTML =
      filtered
        .map((o) => {
          const items = Object.values(o.items || {}).filter(
            (x) => !status || x.status === status,
          );
          return `<article>${orderHeader(o)}${buyerMetaRow(o, true)}${items
            .map((x) => `<div class="item">${itemDetail(x)}</div>`)
            .join("")}${
            Object.keys(o.extras || {}).length
              ? `<div class="finance-box">${Object.values(o.extras || {})
                  .map(
                    (p) =>
                      `<div class="record-line"><span class="record-meta">附加费用：${E(p.reason)} ${p.revoked ? "（已撤销）" : ""}</span><span class="record-amt">${fmtMoney(p.amount)}</span></div>`,
                  )
                  .join("")}</div>`
              : ""
          }</article>`;
        })
        .join("") || '<div class="empty-state">没有找到符合条件的申请</div>';
  };
  $("#history-status").value = filterMemory.history.status || "";
  $("#history-type").value = filterMemory.history.type || "";
  $("#history-query").value = filterMemory.history.query || "";
  ["#history-status", "#history-type", "#history-query"].forEach((selector) => {
    $(selector).addEventListener("input", update);
    $(selector).addEventListener("change", update);
  });
  update();
}

function formatLogEntry(x) {
  const legacyAction = {
    toggle: "变更启用状态",
    reset: "重置口令",
    delete: "删除",
  };
  x = { ...x, action: legacyAction[x.action] || x.action };
  let obj = null;
  try {
    obj = JSON.parse(x.detail);
  } catch {}
  if (!obj || typeof obj !== "object") {
    const legacy =
      typeof x.detail === "string" &&
      x.detail.match(/^(REQ-\S+) (\S+)(?: (.+))?$/);
    if (legacy) {
      const item = state.orders?.[legacy[1]]?.items?.[legacy[2]];
      return {
        sentence: `${E(x.actor)} ${E(x.action)}${item ? `「${E(item.name)}」` : ""}${legacy[3] ? `（${E(legacy[3])}）` : ""}`,
        sub: `${E(legacy[1])} · ${shortDate(x.at)}`,
        diff: "",
      };
    }
    return {
      sentence: `${E(x.actor)} ${E(x.action)}：${E(x.detail)}`,
      sub: date(x.at),
      diff: "",
    };
  }
  const orderId = obj.单号 || obj.oid || obj.order;
  const oid = orderId ? `${E(orderId)} · ` : "";
  let sentence = `${E(x.actor)} ${E(x.action)}`;
  let diff = "";
  if (x.action === "提交申请" && Array.isArray(obj.条目)) {
    const names = obj.条目.map((i) => i.名称 || i.name).filter(Boolean);
    sentence = `${E(x.actor)} 提交了${E(obj.类型 || "")}「${E(names[0] || "")}」${names.length > 1 ? ` 等 ${names.length} 项` : ""}`;
  } else if (x.action === "审批申请" && Array.isArray(obj.结果)) {
    const summary = obj.结果
      .map(
        (r) =>
          `${r.条目 || ""} ${r.结果 || ""}${r.原因 ? `（${r.原因}）` : ""}`,
      )
      .join("；");
    sentence = `${E(x.actor)} 审批了申请（${E(summary)}）${obj.采购人 && obj.采购人 !== "无" ? `，指派给 ${E(obj.采购人)}` : ""}`;
  } else if (x.action === "改派采购人") {
    sentence = `${E(x.actor)} 将采购人从 ${E(obj.原采购人)} 改派为 ${E(obj.新采购人)}`;
  } else if (obj.条目 && (obj.金额 || obj.出账总额)) {
    sentence = `${E(x.actor)} ${E(x.action)}「${E(obj.条目)}」¥${E(obj.金额 || obj.出账总额)}${obj.原因 ? `（${E(obj.原因)}）` : ""}`;
  } else if (obj.条目) {
    sentence = `${E(x.actor)} ${E(x.action)}「${E(obj.条目)}」${obj.原因 ? `（${E(obj.原因)}）` : ""}`;
  } else if (obj.姓名) {
    sentence = `${E(x.actor)} ${E(x.action)} · ${E(obj.姓名)}`;
  } else if (obj.费用) {
    sentence = `${E(x.actor)} ${E(x.action)}「${E(obj.费用)}」¥${E(obj.金额 || "")}${obj.原因 ? `（${E(obj.原因)}）` : ""}`;
  }
  if (obj.修改前 && obj.修改后 && typeof obj.修改前 === "object") {
    const diffs = [];
    for (const k of Object.keys(obj.修改后)) {
      const a = obj.修改前[k],
        b = obj.修改后[k];
      if (String(a ?? "") !== String(b ?? "")) {
        const fmt = (v) =>
          typeof v === "boolean"
            ? v
              ? "开启"
              : "关闭"
            : v === "" || v == null
              ? "空"
              : v;
        diffs.push(
          `<div class="log-diff-row">${E(k)}：${E(fmt(a))} → <span class="log-diff-val">${E(fmt(b))}</span></div>`,
        );
      }
    }
    if (diffs.length)
      diff = `<details><summary>查看变更</summary><div class="log-diff">${diffs.join("")}</div></details>`;
  }
  return { sentence, sub: `${oid}${shortDate(x.at)}`, diff };
}

function logs() {
  const list = Object.values(state.logs || {})
    .filter((x) => role("admin") || x.kind === "business")
    .sort((a, b) => b.at - a.at);
  $("#app").innerHTML =
    `${subHeader("操作日志", role("admin") ? '<button id="clear-logs" class="danger btn-sm">清除日志</button>' : "")}<div class="filter-bar"><label><span>日志类型</span><select id="log-type"><option value="">全部类型</option><option value="business">业务操作</option>${role("admin") ? '<option value="person">人员管理</option>' : ""}</select></label><label class="filter-search"><span>关键词</span><input id="log-query" type="search" placeholder="操作人、内容或单号"></label></div><div id="log-list"></div>`;
  let logLimit = 100;
  const update = () => {
    const kind = $("#log-type").value,
      query = $("#log-query").value.trim().toLowerCase();
    const filtered = list.filter(
      (x) =>
        (!kind || x.kind === kind) &&
        (!query ||
          [x.action, x.actor, x.detail].some((v) =>
            String(v || "")
              .toLowerCase()
              .includes(query),
          )),
    );
    if (!filtered.length) {
      $("#log-list").innerHTML =
        '<div class="empty-state">没有找到符合条件的日志</div>';
      return;
    }
    const groups = {};
    for (const x of filtered.slice(0, logLimit)) {
      const g = dayGroupLabel(x.at);
      groups[g] ??= [];
      groups[g].push(x);
    }
    $("#log-list").innerHTML =
      Object.entries(groups)
        .map(
          ([g, items]) =>
            `<div class="date-group-title">${E(g)}</div>${items
              .map((x) => {
                const f = formatLogEntry(x);
                return `<article><div class="log-sentence">${f.sentence}</div><div class="muted" style="margin-top:4px">${f.sub}</div>${f.diff}</article>`;
              })
              .join("")}`,
        )
        .join("") +
      (filtered.length > logLimit
        ? '<button class="secondary" id="more-logs">加载更多日志</button>'
        : "");
    if ($("#more-logs"))
      $("#more-logs").onclick = () => {
        logLimit += 100;
        update();
      };
  };
  $("#log-type").value = filterMemory.logs.type || "";
  $("#log-query").value = filterMemory.logs.query || "";
  ["#log-type", "#log-query"].forEach((selector) => {
    const resetAndUpdate = () => {
      logLimit = 100;
      update();
    };
    $(selector).addEventListener("input", resetAndUpdate);
    $(selector).addEventListener("change", resetAndUpdate);
  });
  if (role("admin")) {
    $("#clear-logs").onclick = () =>
      handle(
        (async () => {
          const confirmed = await confirmDialog(
            "清除全部日志？",
            "将清除所有业务和人员日志，筛选条件不影响清除范围。清除操作本身会保留记录。",
            "",
            "清除日志",
          );
          if (!confirmed) return;
          await change((root) => {
            authorize(root, "admin");
            const count = Object.keys(root.logs || {}).length;
            root.logs = {};
            log(root, "person", "清除日志", `清除了 ${count} 条日志`);
          });
          toast("日志已清除");
        })(),
      );
  }
  update();
}

function people() {
  let list = Object.entries(state.users || {}).sort(
    ([, a], [, b]) => Number(!!b.active) - Number(!!a.active),
  );
  $("#app").innerHTML =
    `${subHeader("人员管理")}<div class="card"><form id="adduser" class="row" style="align-items:end">${field("name", "新增成员姓名")}<button style="flex:0 0 auto">新增成员</button></form></div>${list
      .map(([uid, u]) => {
        const roleTags = [
          ["approver", "审批人", "status-pending"],
          ["drugBuyer", "药品采购人", "status-approved"],
          ["testBuyer", "送测采购人", "status-approved"],
        ]
          .filter(([r]) => u.roles?.[r])
          .map(([, t, cls]) => `<span class="badge ${cls}">${t}</span>`)
          .join("");
        return `<article class="person-card ${u.active ? "" : "is-inactive"}"><div class="person-head"><div><b>${E(u.name)}</b> ${u.active ? "" : '<span class="badge status-withdrawn">已停用</span>'}<div class="person-roles">${roleTags || '<span class="badge">成员</span>'}</div></div></div><div class="card-actions"><button class="secondary btn-sm" data-person="roles" data-id="${E(uid)}">分配角色</button><button class="secondary btn-sm" data-person="toggle" data-id="${E(uid)}">${u.active ? "停用" : "启用"}</button>${role("admin") && !u.roles?.admin ? `<button class="secondary btn-sm" data-person="reset" data-id="${E(uid)}">重置口令</button>` : ""}<button class="danger btn-sm" data-person="delete" data-id="${E(uid)}">删除</button></div></article>`;
      })
      .join("")}`;
  $("#adduser").onsubmit = (e) => {
    e.preventDefault();
    const name = val("name", e.target);
    handle(
      change((root) => {
        authorize(root, "approver");
        if (Object.values(root.users || {}).some((u) => u.name === name))
          throw Error("姓名已存在");
        root.users ??= {};
        root.users[id()] = {
          name,
          password: "",
          active: true,
          version: 1,
          roles: {},
        };
        log(root, "person", "新增人员", name);
      }).then(() => toast(`已新增 ${name}`)),
    );
  };
}
async function personAction(a, uid) {
  const u = state.users?.[uid];
  if (!u || u.roles?.admin) throw Error("该账号暂不支持修改");
  if (a === "roles") {
    let current = u.roles || {};
    const sw = (name, label, desc) =>
      `<label class="switch-option"><div class="switch-meta"><strong>${label}</strong><small>${desc}</small></div><input type="checkbox" name="${name}" ${current[name] ? "checked" : ""}></label>`;
    const values = await modalForm({
      title: `分配角色 · ${u.name}`,
      description: "成员可以同时拥有多个角色，权限叠加生效。",
      fields:
        sw("approver", "审批人", "审批申请、改派采购人、查看统计与管理人员") +
        sw("drugBuyer", "药品采购人", "接收并处理已通过的药品采购单") +
        sw("testBuyer", "送测采购人", "接收并处理已通过的送外测试单"),
      submit: "保存角色",
    });
    if (!values) return false;
    const { approver = false, drugBuyer = false, testBuyer = false } = values;
    if (
      uid === session.id &&
      !approver &&
      !(await confirmDialog(
        "移除自己的审批权限？",
        "保存后你将无法再审批或管理人员。",
        "",
        "移除权限",
      ))
    )
      return false;
    const removedBuyerTypes = [];
    if (current.drugBuyer && !drugBuyer) removedBuyerTypes.push("drug");
    if (current.testBuyer && !testBuyer) removedBuyerTypes.push("test");
    if (removedBuyerTypes.length) {
      const pending = pendingOrdersForBuyer(uid, removedBuyerTypes);
      if (
        pending.itemCount > 0 &&
        !(await confirmDialog(
          "取消采购角色？",
          `${u.name} 名下还有 ${pending.orderCount} 单（共 ${pending.itemCount} 项）待采购申请，移除角色后请在「全部申请」中改派采购人。`,
          "",
          "继续保存",
        ))
      )
        return false;
    }
    await change((root) => {
      authorize(root, "approver");
      if (!root.users[uid] || root.users[uid].roles?.admin)
        throw Error("该账号暂不支持修改");
      if (
        JSON.stringify(root.users[uid].roles || {}) !== JSON.stringify(current)
      )
        throw Error("人员角色已变化，请重新查看后修改");
      root.users[uid].roles = { approver, drugBuyer, testBuyer };
      log(
        root,
        "person",
        "调整角色",
        JSON.stringify({
          姓名: u.name,
          修改前: {
            审批人: !!current.approver,
            药品采购人: !!current.drugBuyer,
            送测采购人: !!current.testBuyer,
          },
          修改后: {
            审批人: approver,
            药品采购人: drugBuyer,
            送测采购人: testBuyer,
          },
        }),
      );
    });
    toast(`已更新 ${u.name} 的角色`);
    return false;
  }
  const verb = {
    toggle: u.active ? "停用" : "启用",
    reset: "重置口令",
    delete: "删除",
  }[a];
  let confirmDesc = `确认要${verb}成员 ${u.name} 吗？`;
  if (a === "toggle" && u.active) {
    const pending = pendingOrdersForBuyer(uid);
    if (pending.itemCount > 0)
      confirmDesc += `\n\n注意：该成员名下还有 ${pending.orderCount} 单（共 ${pending.itemCount} 项）待采购申请，停用后请在「全部申请」中改派采购人。`;
  }
  if (!(await confirmDialog(`${verb} ${u.name}？`, confirmDesc, "", verb)))
    return false;
  await change((root) => {
    authorize(root, "approver");
    let target = root.users[uid];
    if (!target || target.roles?.admin) throw Error("该账号暂不支持修改");
    if (a === "toggle") {
      if (target.active !== u.active) throw Error("账号状态已变化，请重新查看");
      target.active = !target.active;
      target.version++;
    }
    if (a === "reset") {
      authorize(root, "admin");
      target.password = "";
      target.version++;
    }
    if (a === "delete") {
      if (!target) throw Error("人员不存在");
      let used =
        Object.values(root.orders || {}).some(
          (o) => o.applicant === uid || o.buyer === uid,
        ) ||
        Object.values(root.logs || {}).some((l) => l.actor === target.name);
      if (used) throw Error("该人员已有历史记录，只能停用");
      delete root.users[uid];
    }
    log(root, "person", verb, u.name);
  });
  toast(`已${verb} ${u.name}`);
  return false;
}

function password() {
  $("#app").innerHTML =
    `${subHeader("修改口令")}<div class="card"><form id="pass">${field("old", "当前口令", "", true, "password")}${field("new", "新口令（至少 6 位）", "", true, "password")}${field("confirm", "确认新口令", "", true, "password")}<button style="width:100%;margin-top:8px">保存新口令</button></form></div>`;
  $("#pass").onsubmit = (e) => {
    e.preventDefault();
    let old = val("old"),
      next = val("new");
    if (next.length < 6 || next !== val("confirm"))
      return toast("新口令至少 6 位且两次输入一致", true);
    handle(
      change((root) => {
        let u = root.users[session.id];
        if (u.password !== old) throw Error("当前口令不正确");
        u.password = next;
        u.version++;
        log(root, "person", "修改口令", session.name);
      }).then(() => {
        session = null;
        localStorage.removeItem("lab-session");
        render();
        toast("口令已修改，请重新登录");
      }),
    );
  };
}

function backup() {
  $("#app").innerHTML =
    `${subHeader("备份与恢复")}<div class="card"><h3>数据备份</h3><p class="muted" style="margin:6px 0 12px">备份包含全部申请、日志和明文口令，请妥善保管。</p><button id="export">导出完整备份</button><p class="download-hint">如微信内无法下载，请点右上角在浏览器中打开</p></div><div class="card"><h3>从备份恢复</h3><label><span>选择备份 JSON 文件</span><input type="file" id="restore" accept="application/json,.json"></label><button id="restorebtn" class="danger">恢复备份</button></div><div class="card"><h3>测试期一键重置</h3><p class="muted" style="margin:6px 0 8px">一键清空所有测试申请单与操作日志（仅你本人可见此入口）。</p><label class="check-option"><input type="checkbox" id="reset-users"><span>同时删除除自己外的其他测试人员</span></label><div class="row" style="margin-top:8px"><button id="resetbtn" class="danger">一键重置数据</button></div></div>`;
  $("#export").onclick = () =>
    download(
      JSON.stringify(
        {
          format: "lab-procurement-v1",
          exportedAt: new Date().toISOString(),
          data: state,
        },
        null,
        2,
      ),
      `lab-backup-${today()}.json`,
    );
  $("#restorebtn").onclick = () =>
    handle(
      (async () => {
        let file = $("#restore").files[0];
        if (!file) throw Error("请选择备份文件");
        let data = JSON.parse(await file.text());
        if (data.format !== "lab-procurement-v1" || !data.data?.users)
          throw Error("备份格式不正确");
        if (
          !(await confirmDialog(
            "恢复备份？",
            `备份时间：${data.exportedAt}\n人员 ${Object.keys(data.data.users).length} 人，申请 ${Object.keys(data.data.orders || {}).length} 单。恢复将覆盖当前全部数据。`,
            "",
            "下一步",
          ))
        )
          return;
        // The comparison must use the exact snapshot downloaded before confirmation.
        const beforeRestore = JSON.stringify(state);
        download(
          JSON.stringify(
            {
              format: "lab-procurement-v1",
              exportedAt: new Date().toISOString(),
              data: JSON.parse(beforeRestore),
            },
            null,
            2,
          ),
          `恢复前备份-${today()}.json`,
        );
        if (
          !(await confirmDialog(
            "确认覆盖当前数据？",
            "请确认恢复前备份已下载并保存。覆盖后无法撤销。",
            "",
            "确认恢复",
          ))
        )
          return;
        if (
          Object.values(data.data.users).filter((u) => u?.roles?.admin)
            .length !== 1
        )
          throw Error("备份必须包含且仅包含一名系统管理员");
        const restored = await db.ref().transaction(
          (root) => {
            if (
              !activeIn(root) ||
              !root.users[session.id]?.roles?.admin ||
              JSON.stringify(root) !== beforeRestore
            )
              return;
            const restoredData = data.data;
            for (const [uid, u] of Object.entries(restoredData.users))
              u.version =
                Math.max(u.version || 0, root.users?.[uid]?.version || 0) + 1;
            log(
              restoredData,
              "person",
              "恢复备份",
              JSON.stringify({ 备份时间: data.exportedAt }),
            );
            return restoredData;
          },
          undefined,
          false,
        );
        if (!restored.committed)
          throw Error(
            "恢复未完成：数据可能已变化或管理员权限已失效，请重新备份并尝试",
          );
        session = null;
        localStorage.removeItem("lab-session");
        render();
        toast("已恢复，请重新登录");
      })(),
    );
  $("#resetbtn").onclick = () =>
    handle(
      (async () => {
        const clearUsers = $("#reset-users").checked;
        const desc = clearUsers
          ? "将清空全部申请单、全部操作日志，并删除除你本人以外的所有成员。此操作不可撤销。"
          : "将清空全部申请单与操作日志，保留现有人员名单。此操作不可撤销。";
        const res = await modalForm({
          title: "一键重置测试数据",
          description: desc,
          fields: field("confirm", "请输入「重置」确认"),
          submit: "确认重置",
          danger: true,
        });
        if (!res) return;
        if (res.confirm !== "重置") throw Error("请输入「重置」二字以确认");
        await change((root) => {
          authorize(root, "admin");
          root.orders = {};
          root.logs = {};
          if (clearUsers) {
            const me = root.users?.[session.id];
            root.users = me ? { [session.id]: me } : {};
          }
        });
        toast(
          clearUsers
            ? "已清空全部申请、日志和测试人员"
            : "已清空全部申请与日志",
        );
      })(),
    );
}

function render() {
  if (loading) return;
  editing = false;
  if (session && !active()) {
    session = null;
    localStorage.removeItem("lab-session");
    toast("登录已失效，请重新登录", true);
  }
  if (!session) return renderLogin();
  session.roles = user().roles || {};
  nav();
  $("#app").onclick = null;
  if (page === "more") morePage();
  else if (page === "new") newPage();
  else if (page === "mine") mine();
  else if (page === "approve" && role("approver")) approve();
  else if (page === "buy" && (role("drugBuyer") || role("testBuyer"))) buy();
  else if (page === "history" && role("approver")) history();
  else if (
    page === "stats" &&
    (role("approver") || role("drugBuyer") || role("testBuyer"))
  )
    stats();
  else if (page === "logs" && role("approver")) logs();
  else if (page === "people" && role("approver")) people();
  else if (page === "backup" && role("admin")) backup();
  else if (page === "password") password();
  else {
    page = "new";
    if (location.hash !== pageHash("new")) {
      try {
        window.history.replaceState(null, "", pageHash("new"));
      } catch {
        location.hash = pageHash("new");
      }
    }
    newPage();
  }
}
function refreshListView() {
  const activeElement = document.activeElement;
  const focusedFilter =
    ["history", "logs", "stats", "mine", "buy"].includes(page) &&
    activeElement?.closest(".filter-bar")
      ? activeElement
      : null;
  const selector = focusedFilter?.id
    ? `#${focusedFilter.id}`
    : focusedFilter?.name
      ? `[name="${focusedFilter.name}"]`
      : null;
  let start, end;
  try {
    start = focusedFilter?.selectionStart;
    end = focusedFilter?.selectionEnd;
  } catch {}
  render();
  const replacement = selector && $(selector);
  if (replacement) {
    replacement.focus({ preventScroll: true });
    try {
      if (start != null && end != null)
        replacement.setSelectionRange(start, end);
    } catch {}
  }
}
function handleInput(event) {
  if (!event.target.closest("#app")) return;
  if (page === "new" && $("#new")) {
    editing = true;
    saveDraft();
    $(".page-heading .heading-summary").textContent = hasDraftContent()
      ? "草稿已自动保存"
      : "";
  } else if (["approve", "password"].includes(page)) editing = true;
  if (page === "history")
    filterMemory.history = {
      status: $("#history-status").value,
      type: $("#history-type").value,
      query: $("#history-query").value,
    };
  if (page === "logs")
    filterMemory.logs = {
      type: $("#log-type").value,
      query: $("#log-query").value,
    };
  if (page === "mine" && $("#mine-query"))
    filterMemory.mine = { query: $("#mine-query").value };
  if (page === "buy" && $("#buy-query"))
    filterMemory.buy = { query: $("#buy-query").value };
}
document.addEventListener("input", handleInput);
document.addEventListener("change", handleInput);
document.addEventListener("focusout", (event) => {
  if (
    !event.target.closest("#app") ||
    !["new", "approve", "password"].includes(page)
  )
    return;
  setTimeout(() => {
    if (!$("#app").contains(document.activeElement)) {
      editing = false;
      if (pendingRedraw && !$("#modal").open) {
        pendingRedraw = false;
        updateBanner();
        if (page === "new") saveDraft();
        render();
      }
    }
  }, 0);
});
document.addEventListener("click", (e) => {
  const refreshBtn = e.target.closest("#update-refresh");
  if (refreshBtn) {
    if (page === "new") saveDraft();
    editing = false;
    pendingRedraw = false;
    updateBanner();
    render();
    return;
  }
  const toastEl = e.target.closest("#toast");
  if (toastEl) {
    toastEl.style.display = "none";
    clearTimeout(toastTimer);
    return;
  }
  const copyBtn = e.target.closest("[data-copy-id]");
  if (copyBtn) {
    const text = copyBtn.dataset.copyId;
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(
        () => toast(`已复制单号 ${text}`),
        () => toast(`单号：${text}`),
      );
    } else toast(`单号：${text}`);
    return;
  }
  let back = e.target.closest("[data-back]");
  if (back) {
    goPage(back.dataset.back);
    return;
  }
  let b = e.target.closest("[data-act]");
  if (b)
    handle(
      action(b.dataset.act, b.dataset.o, b.dataset.i, b.dataset.record).then(
        (result) => {
          if (result !== false) toast("已保存");
        },
      ),
    );
  let p = e.target.closest("[data-person]");
  if (p)
    handle(
      personAction(p.dataset.person, p.dataset.id).then((result) => {
        if (result !== false) toast("已保存");
      }),
    );
});
try {
  session = JSON.parse(localStorage.getItem("lab-session") || "null");
  if (session) loadDraft();
  const initialPage = parsePageHash();
  if (PAGES.includes(initialPage)) page = initialPage;
  if (
    !window.firebase ||
    !window.FIREBASE_CONFIG ||
    window.FIREBASE_CONFIG.projectId === "YOUR_PROJECT"
  )
    throw Error("请先配置 config/firebase-env.js");
  firebase.initializeApp(window.FIREBASE_CONFIG);
  db = firebase.database();
  try {
    db.ref(".info/connected").on(
      "value",
      (snapshot) => {
        const connected = snapshot.val();
        if (typeof connected !== "boolean") return;
        connectionState = connected;
        updateNetworkWarning();
      },
      () => {},
    );
  } catch {} // The status path may be unavailable in lightweight test environments.
  let timeout = setTimeout(() => {
    if (loading)
      $("#app").innerHTML =
        '<div class="empty-state"><p>网络连接较慢，请检查网络或刷新重试</p></div>';
  }, 10000);
  db.ref().on(
    "value",
    (snap) => {
      clearTimeout(timeout);
      state = snap.val() || {};
      loading = false;
      if (
        session &&
        active() &&
        ((editing && ["new", "approve", "password"].includes(page)) ||
          $("#modal").open)
      ) {
        pendingRedraw = true;
        updateBanner();
        nav();
      } else {
        pendingRedraw = false;
        updateBanner();
        refreshListView();
      }
    },
    (error) => {
      $("#app").textContent = "数据库连接失败：" + error.message;
    },
  );
} catch (e) {
  $("#app").textContent = e.message;
}
