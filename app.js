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
  dayFromTs = (t) =>
    new Date(t - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10),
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
    const d = dayFromTs(t);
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
  moneyField = (name, label, value = "", placeholder = "0.00") =>
    `<label><span>${label}</span><div class="money-input-wrap"><span class="money-prefix">¥</span><input name="${name}" type="text" inputmode="decimal" autocomplete="off" value="${E(value)}" placeholder="${E(placeholder)}" required></div></label>`;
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
  pendingRedraw = false,
  timeoutUncertain = false,
  cancelModal = null,
  recentOrderId = null,
  mineTab = "pending";
const MAX_SESSIONS = 2,
  SESSION_IDLE_MS = 60 * 60 * 1000;
const PAGES = [
  "new",
  "mine",
  "approve",
  "more",
  "history",
  "stats",
  "logs",
  "people",
  "backup",
  "password",
];
const filterMemory = { history: {}, logs: {}, mine: {} };
const uncertainTransactions = new Set();
// 审批页未提交的勾选按单据暂存，切页核对后回到审批页可恢复；revision 变化或提交成功后清除。
const decisionDrafts = new Map();

function resetFilters() {
  for (const key of Object.keys(filterMemory)) filterMemory[key] = {};
  decisionDrafts.clear();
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
let lastRenderedPage = null;
let suppressNextOnValue = false;
function segmentedControl(label, attribute, choices, selected) {
  const buttons = choices.map(([key, text]) =>
    `<button type="button" ${attribute}="${E(key)}" aria-pressed="${key === selected}">${E(text)}</button>`,
  ).join("");
  return `<div class="segmented" role="group" aria-label="${E(label)}">${buttons}</div>`;
}
function focusSelectedSegment() {
  const selected = $('.segmented button[aria-pressed="true"]');
  if (!selected) return;
  selected.closest(".segmented").classList.add("did-switch");
  selected.focus({ preventScroll: true });
}
async function collapseCard(article) {
  if (!article?.isConnected) return;
  const nextCard = article.nextElementSibling;
  const headerBottom = $("header").getBoundingClientRect().bottom;
  const rect = article.getBoundingClientRect();
  const wasInView = rect.bottom > headerBottom && rect.top < window.innerHeight;
  article.style.maxHeight = `${article.offsetHeight}px`;
  void article.offsetWidth;
  article.classList.add("card-leaving");
  if (
    typeof window.matchMedia === "function" &&
    !window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
    await new Promise((resolve) => setTimeout(resolve, 210));
  if (wasInView && nextCard?.isConnected && document.activeElement === document.body) {
    const heading = nextCard.querySelector("h3");
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    const offset = nextCard.getBoundingClientRect().top - headerBottom - 8;
    if (offset < 0) window.scrollBy?.(0, offset);
  }
}
function toast(s, isError = false) {
  const el = $("#toast");
  el.textContent = s;
  el.classList.toggle("is-error", !!isError);
  el.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(
    () => el.classList.remove("is-visible"),
    isError ? 4000 : 2500,
  );
}
function modalForm({
  title,
  description = "",
  readOnly = false,
  fields = "",
  submit = "保存",
  danger = false,
  setup = null,
}) {
  const dialog = $("#modal");
  if (dialog.open) return Promise.resolve(null);
  dialog.innerHTML = `<form id="modal-form" class="modal-sheet"><div class="sheet-handle"></div><div class="modal-head"><div><h2 id="modal-title">${E(title)}</h2></div><button type="button" class="icon-button" id="modal-close" aria-label="关闭">${icon("close")}</button></div>${description ? `<p class="modal-description">${E(description)}</p>` : ""}<div class="modal-fields">${fields}</div><div class="modal-actions"><button type="button" class="secondary" id="modal-cancel">取消</button><button type="submit" ${connectionState === false && !readOnly ? "disabled" : ""} class="${danger ? "danger" : ""}">${E(submit)}</button></div></form>`;
  dialog.dataset.readOnly = String(readOnly);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      cancelModal = null;
      dialog.onclick = null;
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
    dialog.onclose = () => finish(null);
    dialog.onclick = readOnly
      ? (event) => {
          if (event.target === dialog) finish(null);
        }
      : null;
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
    if (setup) setup(dialog);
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
function adminNames() {
  return new Set(Object.values(state.users || {})
    .filter((u) => u.roles?.admin === true && typeof u.name === "string" && u.name)
    .map((u) => u.name));
}
function hasValidSessionIn(u) {
  return !!(
    u &&
    u.active &&
    u.version === session?.version &&
    session?.token &&
    u.sessions?.[session.token]
  );
}
function active() {
  return hasValidSessionIn(user());
}
function activeIn(root) {
  return hasValidSessionIn(root?.users?.[session?.id]);
}
function saveSession() {
  try {
    localStorage.setItem("lab-session", JSON.stringify(session));
  } catch {}
}
function touchLocalSession() {
  if (!session) return;
  session.lastActiveAt = Date.now();
  saveSession();
}
function removeRemoteSession(uid, token) {
  if (!db || !uid || !token) return;
  try {
    db.ref().transaction(
      (root) => {
        if (root?.users?.[uid]?.sessions?.[token]) {
          delete root.users[uid].sessions[token];
          return root;
        }
      },
      undefined,
      false,
    );
  } catch {}
}
function signOutLocal(message = "", isError = false, clearRemote = false) {
  const prevUid = session?.id,
    prevToken = session?.token;
  if (cancelModal) cancelModal();
  clearDraft();
  session = null;
  draft = [{}];
  draftType = "drug";
  page = "new";
  editing = false;
  pendingRedraw = false;
  resetFilters();
  updateBanner();
  try {
    localStorage.removeItem("lab-session");
  } catch {}
  try {
    window.history.replaceState(null, "", pageHash("new"));
  } catch {
    location.hash = pageHash("new");
  }
  if (clearRemote && prevUid && prevToken)
    removeRemoteSession(prevUid, prevToken);
  if (!loading) renderLogin();
  if (message) toast(message, isError);
}
function expireSessionIfIdle() {
  if (!session) return false;
  if (Date.now() - (session.lastActiveAt || 0) > SESSION_IDLE_MS) {
    signOutLocal("离开页面超过 1 小时，请重新登录", true, true);
    return true;
  }
  return false;
}
function registerSession(u, now) {
  u.sessions ??= {};
  for (const [tok, info] of Object.entries(u.sessions)) {
    if (now - (info?.lastSeen || info?.createdAt || 0) > SESSION_IDLE_MS)
      delete u.sessions[tok];
  }
  const token = id();
  u.sessions[token] = { createdAt: now, lastSeen: now };
  const ordered = Object.entries(u.sessions).sort(
    ([, a], [, b]) => (a?.createdAt || 0) - (b?.createdAt || 0),
  );
  while (ordered.length > MAX_SESSIONS) {
    const [oldest] = ordered.shift();
    delete u.sessions[oldest];
  }
  return token;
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
async function change(fn, submitButton, opts = {}) {
  if (expireSessionIfIdle()) throw Error("离开页面超过 1 小时，请重新登录");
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
    if (opts.beforeRender) suppressNextOnValue = true;
    const transaction = db.ref().transaction(
      (root) => {
        if (timedOut) return;
        try {
          root ??= {};
          if (session !== actor || !activeIn(root))
            throw Error("登录已失效，请重新登录");
          const sess = root.users?.[session.id]?.sessions?.[session.token];
          if (sess) sess.lastSeen = Date.now();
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
    if (!result.committed) {
      throw Error(error || "数据已变化，请刷新重试");
    }
    touchLocalSession();
    editing = false;
    state = result.snapshot.val() || {};
    if (opts.beforeRender) await opts.beforeRender();
    pendingRedraw = false;
    updateBanner();
    suppressNextOnValue = false;
    render();
  } finally {
    suppressNextOnValue = false;
    if (pendingRedraw) updateBanner();
    clearTimeout(timer);
    busy = false;
    if (submitButton?.isConnected) {
      submitButton.innerHTML = originalButton;
      submitButton.disabled = false;
    }
  }
}

// 并发冲突后主动拉取一次最新快照，避免停留在旧 revision 的表单上。
async function syncLatestState() {
  try {
    const snapshot = await db.ref().once("value");
    if (snapshot) state = snapshot.val() || {};
  } catch {
    // 订阅仍会推送最新数据，这里失败不阻断刷新
  }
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
  if (
    mode === "ownerOrApprover" &&
    (!o || (o.applicant !== session.id && !u.roles?.admin && !u.roles?.approver))
  )
    throw Error("仅申请人本人或审批人可操作");
}
function handle(p) {
  Promise.resolve(p).catch((e) => toast(e.message || String(e), true));
}

function login() {
  const name = val("name"),
    pass = val("password");
  const found = Object.entries(state.users || {}).find(
    ([, u]) => u.name === name && u.active,
  );
  if (!found) throw Error("姓名不在启用名单中");
  const [uid, u] = found;
  const isFirstSet = !u.password;
  if (isFirstSet) {
    if (pass.length < 6) throw Error("口令至少 6 位");
    if (pass !== val("confirm")) throw Error("两次输入的口令不一致");
  } else if (u.password !== pass) {
    throw Error("姓名或口令不正确");
  }
  let assignedToken = "",
    now = Date.now(),
    err = "";
  return db
    .ref()
    .transaction(
      (root) => {
        const x = root?.users?.[uid];
        if (!x || !x.active) {
          err = "账号已停用";
          return;
        }
        now = Date.now();
        if (isFirstSet) {
          if (x.password) {
            err = "账号状态已变化，请重试";
            return;
          }
          x.password = pass;
          x.version = (x.version || 0) + 1;
          root.logs ??= {};
          root.logs[id()] = {
            kind: "person",
            action: "设置口令",
            actor: x.name,
            at: now,
            detail: "首次设置或重置后设置",
          };
        } else if (x.password !== pass) {
          err = "姓名或口令不正确";
          return;
        }
        assignedToken = registerSession(x, now);
        return root;
      },
      undefined,
      false,
    )
    .then((res) => {
      if (!res.committed) throw Error(err || "账号状态已变化，请重试");
      state = res.snapshot.val() || {};
      const current = state.users[uid];
      session = {
        id: uid,
        name: current.name,
        version: current.version,
        roles: current.roles || {},
        token: assignedToken,
        lastActiveAt: now,
      };
      saveSession();
      resetFilters();
      loadDraft();
      render();
    });
}
function renderLogin() {
  const users = Object.values(state.users || {})
    .filter((u) => u.active && !u.roles?.admin)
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
  const primary = [
    ["new", "申请"],
    ["mine", "我的"],
  ];
  if (canApprove) primary.push(["approve", "审批"]);
  primary.push(["more", "更多"]);
  const primaryPages = primary.map(([key]) => key);
  const moreActive = !primaryPages.includes(page) || page === "more";
  $("#who").innerHTML =
    `<span class="user-name">${E(session.name)}</span><button class="logout-button" id="logout">退出</button>`;
  $("#logout").onclick = () => signOutLocal("", false, true);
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
              : 0;
          return count
            ? `<span class="nav-badge">${count > 99 ? "99+" : count}</span>`
            : "";
        })()}</span><span>${title}</span></button>`,
    )
    .join("");
  $("#nav").onclick = (event) => {
    const key = event.target.closest("[data-page]")?.dataset.page;
    if (key) goPage(key);
  };
}
function morePage() {
  const records = [],
    management = [];
  if (role("approver")) {
    records.push(["history", "全部申请"], ["stats", "支出统计"]);
    management.push(["logs", "操作日志"], ["people", "人员管理"]);
  }
  if (role("admin")) management.push(["backup", "备份与恢复"]);
  management.push(["password", "修改口令"]);
  const group = (title, links) =>
    links.length
      ? `<section class="workspace-section"><h3>${title}</h3><div class="workspace-list">${links.map(([key, label]) => `<button class="workspace-link" data-workspace="${key}"><span class="workspace-icon">${icon(key)}</span><span>${label}</span><span class="chevron">${icon("arrow")}</span></button>`).join("")}</div></section>`
      : "";
  $("#app").innerHTML =
    `<h2>更多</h2>${group("查询与核账", records)}${group("管理与账号", management)}`;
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
  return `<article class="draft" data-i="${i}"><div class="draft-head"><h3>条目 ${i + 1}</h3>${draft.length > 1 ? `<button type="button" class="ghost btn-sm remove" data-i="${i}">移除</button>` : ""}</div>${field("name", drug ? "药品名称" : "测试项目", item.name, true, "text", 'list="dl-name"')}${field("spec", drug ? "规格型号（如 500 mL/瓶）" : "测试说明（如 1 小时电镜、3 个样）", item.spec, true, "text", 'list="dl-spec"')}${field("quantity", drug ? "数量" : "样品数或时长", item.quantity, drug)}${moneyField("price", drug ? "该项总价（元）" : "测试总费用（元）", item.price ?? "", drug ? "填写该项总金额，非单价" : "填写本次测试总费用")}${field("vendor", drug ? "采购平台或公司" : "测试平台或机构", item.vendor || "", true, "text", 'list="dl-vendor" placeholder="填写具体平台或机构名称"')}${field("note", "补充说明", item.note, false)}</article>`;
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
      ["name", "spec", "quantity", "price", "vendor", "note"].map((k) => [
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
      d.price ||
      d.note ||
      (d.vendor && d.vendor !== "待定"),
  );
}
function calcDraftTotal() {
  let sum = 0;
  for (const d of draft) {
    try {
      if (d.price !== undefined && String(d.price).trim() !== "")
        sum += cents(String(d.price).trim());
    } catch {}
  }
  return sum;
}
function updateDraftSummary() {
  const info = $(".sticky-submit-info");
  if (info)
    info.innerHTML = `共 <strong>${draft.length}</strong> 项 · 合计 <strong>${fmtMoney(calcDraftTotal())}</strong>`;
  const hint = $(".page-heading .heading-summary");
  if (hint) hint.textContent = hasDraftContent() ? "草稿已自动保存" : "";
}
function newPage() {
  $("#app").innerHTML =
    `<div class="page-heading"><h2>我要申请</h2><span class="heading-summary">${hasDraftContent() ? "草稿已自动保存" : ""}</span></div>${segmentedControl("申请类型", "data-type", [["drug", "药品采购"], ["test", "送外测试"]], draftType)}${collectSuggestions()}<form id="new">${draft.map((item, i) => itemInputs(i, item)).join("")}<button type="button" class="btn-dashed" id="add">${icon("new")}<span>新增条目</span></button><div class="sticky-submit"><span class="sticky-submit-info">共 <strong>${draft.length}</strong> 项 · 合计 <strong>${fmtMoney(calcDraftTotal())}</strong></span><button type="submit">提交申请</button></div></form>`;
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
      focusSelectedSegment();
    };
  });
  $("#add").onclick = () => {
    draft = readDraft(true);
    draft.push({});
    saveDraft(false);
    render();
    const added = $("#new .draft:last-of-type");
    if (added) {
      editing = true;
      added.classList.add("card-highlight");
      added.querySelector('input[name="name"]')?.focus({ preventScroll: true });
      added.scrollIntoView?.({ block: "start", behavior: "auto" });
    }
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
    let items;
    try {
      items = readDraft().map((x) => {
        const price = cents(x.price);
        return {
          name: x.name,
          spec: x.spec,
          quantity: x.quantity,
          vendor: x.vendor,
          note: x.note,
          price,
          originalPrice: price,
          id: id(),
          status: "pending",
        };
      });
    } catch (err) {
      return toast(err.message, true);
    }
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
            合计: money(items.reduce((s, x) => s + x.price, 0)),
            条目: items.map(
              ({ id, name, spec, quantity, price, vendor, note }) => ({
                条目编号: id,
                名称: name,
                规格: spec,
                数量: quantity,
                金额: money(price),
                平台: vendor,
                说明: note,
              }),
            ),
          }),
        );
      }, e.currentTarget.querySelector('button[type="submit"]')).then(() => {
        draft = [{}];
        clearDraft();
        recentOrderId = createdOid;
        mineTab = "pending";
        page = "mine";
        goPage("mine");
        toast(`已提交 ${items.length} 项申请`);
      }),
    );
  };
}

const statuses = {
  pending: "待审批",
  approved: "已通过",
  done: "已通过",
  rejected: "已驳回",
  withdrawn: "已撤回",
  cancelled: "已取消",
};
function itemPrice(x) {
  if (typeof x.price === "number") return x.price;
  const paid = Object.values(x.payments || {}).reduce(
    (s, p) => s + (p.amount || 0),
    0,
  );
  const refunded = Object.values(x.refunds || {}).reduce(
    (s, p) => s + (p.amount || 0),
    0,
  );
  return paid - refunded;
}
function isEffectiveItem(x) {
  return x.status === "approved" || x.status === "done";
}
function orders() {
  return Object.values(state.orders || {}).sort(
    (a, b) => b.createdAt - a.createdAt,
  );
}
function itemDetail(x, showTimeline = false, orderCreatedAt = null) {
  const price = itemPrice(x);
  const orig =
    typeof x.originalPrice === "number" && x.originalPrice !== price
      ? x.originalPrice
      : null;
  const summaryParts = [
    x.spec && x.quantity
      ? `${E(x.spec)} × ${E(x.quantity)}`
      : E(x.spec || x.quantity || ""),
    x.vendor ? link(x.vendor) : "",
  ].filter(Boolean);
  const timelineHtml = showTimeline
    ? (() => {
        const steps = [];
        if (orderCreatedAt) steps.push(`提交 ${shortDate(orderCreatedAt)}`);
        if (x.reviewedAt)
          steps.push(
            `${x.status === "rejected" ? "驳回" : "通过"}${x.reviewedBy ? `(${x.reviewedBy})` : ""} ${shortDate(x.reviewedAt)}`,
          );
        if (x.cancelledAt) steps.push(`取消 ${shortDate(x.cancelledAt)}`);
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
  return `<div class="item-heading"><b>${E(x.name)}</b><span class="item-heading-right">${orig !== null ? `<span class="price-orig">${fmtMoney(orig)}</span>` : ""}<span class="item-amount">${fmtMoney(price)}</span><span class="badge status-${E(x.status)}">${statuses[x.status] || E(x.status)}</span></span></div><div class="item-summary">${summaryParts.join(" · ")}</div>${x.note ? `<div class="item-quote">说明：${E(x.note)}</div>` : ""}${x.priceNote ? `<div class="item-quote">调价说明：${E(x.priceNote)}</div>` : ""}${x.reviewNote ? `<div class="item-reject-box">驳回理由：${E(x.reviewNote)}</div>` : ""}${x.cancelNote ? `<div class="item-quote">取消原因：${E(x.cancelNote)}</div>` : ""}${timelineHtml}`;
}
function orderHeader(o) {
  const items = Object.values(o.items || {});
  const counts = {};
  items.forEach((x) => {
    const label = statuses[x.status] || x.status;
    counts[label] = (counts[label] || 0) + 1;
  });
  const total = items
    .filter((x) => !["rejected", "withdrawn", "cancelled"].includes(x.status))
    .reduce((s, x) => s + itemPrice(x), 0);
  const summaryText = Object.entries(counts)
    .map(([s, n]) => `${s} ${n}`)
    .join("，");
  const segs = items
    .map(
      (x) =>
        `<span class="progress-seg seg-${E(x.status)}" style="flex:1"></span>`,
    )
    .join("");
  return `<div class="order-heading"><h3>${o.type === "drug" ? "药品采购" : "送外测试"} · ${E(o.applicantName)}</h3><span class="order-rel-time" title="${E(date(o.createdAt))}">${relTime(o.createdAt)}</span></div><div class="order-meta"><button type="button" class="order-id-btn" data-copy-id="${E(o.id)}" title="点击复制单号">${E(o.id)}</button><span>${total > 0 ? `有效合计 ${fmtMoney(total)}` : date(o.createdAt)}</span></div>${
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
            (x) =>
              `${x.id}=${x.status}:${itemPrice(x)}:${x.reviewedAt || 0}:${x.cancelledAt || 0}`,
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

function actionsFor(item, order, view) {
  const isMine = order.applicant === session.id;
  const canAdjust = role("approver");
  if (view === "mine" && isMine) {
    if (item.status === "pending")
      return [
        ["withdraw", "撤回", "danger"],
        ["edit", "修改", "secondary"],
      ];
    if (isEffectiveItem(item))
      return [
        ...(canAdjust
          ? [
              ["cancel", "取消此项", "danger"],
              ["adjustprice", "调整金额", "secondary"],
            ]
          : []),
        ["copy", "再来一单", "ghost"],
      ];
    if (["rejected", "withdrawn", "cancelled"].includes(item.status))
      return [
        ["copy", item.status === "rejected" ? "复制重提" : "再来一单", "ghost"],
      ];
    return [];
  }
  if (view === "history" && canAdjust && isEffectiveItem(item)) {
    return [
      ["cancel", "取消此项", "danger"],
      ["adjustprice", "调整金额", "secondary"],
    ];
  }
  return [];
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
function orderMatchesQuery(o, query) {
  if (!query) return true;
  return [
    o.id,
    o.applicantName,
    ...Object.values(o.items || {}).flatMap((x) => [x.name, x.spec, x.vendor]),
  ].some((v) => String(v || "").toLowerCase().includes(query));
}

function mine() {
  markMineSeen();
  const all = orders().filter((o) => o.applicant === session.id);
  const hasPending = (o) =>
    Object.values(o.items || {}).some((x) => x.status === "pending");
  const pendingList = all.filter(hasPending);
  const handledList = all.filter((o) => !hasPending(o));
  const visible = mineTab === "pending" ? pendingList : handledList;
  const renderOrder = (o) =>
    `<article class="${o.id === recentOrderId ? "card-highlight" : ""}">${orderHeader(o)}${Object.values(
      o.items || {},
    )
      .map(
        (x) =>
          `<div class="item">${itemDetail(x, true, o.createdAt)}${renderItemActions(x, o, "mine")}</div>`,
      )
      .join("")}</article>`;
  if (recentOrderId) setTimeout(() => (recentOrderId = null), 1600);
  $("#app").innerHTML =
    `<h2>我的申请</h2>${segmentedControl("申请状态", "data-mine-tab", [
      ["pending", `待审批 (${pendingList.length})`],
      ["handled", `已处理 (${handledList.length})`],
    ], mineTab)}${all.length ? '<div class="filter-bar"><label class="filter-search"><span>搜索</span><input id="mine-query" type="search" placeholder="条目名称、规格、平台或单号"></label></div>' : ""}<div id="mine-list"></div>`;
  const updateMine = () => {
    const query = ($("#mine-query")?.value || "").trim().toLowerCase();
    const filtered = visible.filter((o) => orderMatchesQuery(o, query));
    $("#mine-list").innerHTML = filtered.length
      ? filtered.map(renderOrder).join("")
      : `<div class="empty-state"><p>${query ? "没有找到符合条件的申请" : mineTab === "pending" ? "暂无待审批的申请" : "暂无已处理的申请"}</p>${all.length || query ? "" : '<button data-goto="new">去申请</button>'}</div>`;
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
      if (button.dataset.mineTab === mineTab) return;
      mineTab = button.dataset.mineTab;
      mine();
      focusSelectedSegment();
    };
  });
}

function approve() {
  const list = orders()
    .filter((o) =>
      Object.values(o.items || {}).some((x) => x.status === "pending"),
    )
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  const pendingItems = list.reduce(
    (sum, o) =>
      sum +
      Object.values(o.items || {}).filter((x) => x.status === "pending").length,
    0,
  );
  const pendingAmount = list.reduce(
    (sum, o) =>
      sum +
      Object.values(o.items || {})
        .filter((x) => x.status === "pending")
        .reduce((s, x) => s + itemPrice(x), 0),
    0,
  );
  const app = $("#app");
  if (!app.querySelector("#approval-totals")) {
    app.innerHTML = '<div class="page-heading"><h2>审批待办</h2><span id="approval-totals" class="heading-summary"></span></div>';
  }
  const totals = $("#approval-totals");
  totals.textContent = `待审 ${list.length} 单 · ${pendingItems} 项 · ${fmtMoney(pendingAmount)}`;
  const revisions = new Map(list.map((o) => [o.id, String(o.revision)]));
  const cards = new Map();
  for (const form of app.querySelectorAll(".review")) {
    const card = form.closest("article");
    if (revisions.get(form.dataset.o) === form.dataset.rev) {
      cards.set(form.dataset.o, card);
    } else {
      decisionDrafts.delete(form.dataset.o);
      card.remove();
    }
  }
  if (!list.length) {
    if (!app.querySelector(".empty-state"))
      app.insertAdjacentHTML("beforeend", '<div class="empty-state"><p>暂无待审批申请，所有申请都已处理</p></div>');
    return;
  }
  app.querySelector(".empty-state")?.remove();
  let previous = totals.parentElement;
  const newForms = [];
  for (const order of list) {
    const existing = cards.get(order.id);
    if (existing) {
      if (previous.nextElementSibling !== existing) previous.after(existing);
      previous = existing;
      continue;
    }
    const items = Object.values(order.items || {}).filter((x) => x.status === "pending");
    const rows = items.map((item, index) => {
      const reasonId = `review-reason-${E(order.id)}-${index}`;
      return `<div class="item" data-item="${E(item.id)}">${itemDetail(item)}
        <input type="hidden" name="decision">
        <div class="decision-group" role="group" aria-label="${E(item.name)}审批结果">
          <button type="button" class="decision-btn" aria-pressed="false" data-pick="approved">通过</button>
          <button type="button" class="decision-btn" aria-pressed="false" aria-expanded="false" aria-controls="${reasonId}" data-pick="rejected">驳回</button>
        </div>
        <div id="${reasonId}" class="reason-field" aria-hidden="true"><div class="reason-inner">
          <label><span>驳回理由</span><input name="reason" type="text" disabled aria-describedby="${reasonId}-error"></label>
          <p class="reason-error" id="${reasonId}-error" hidden>请填写此项的驳回理由</p>
        </div></div>
      </div>`;
    }).join("");
    previous.insertAdjacentHTML("afterend", `<article>${orderHeader(order)}
      <form class="review" data-o="${E(order.id)}" data-rev="${E(order.revision)}" novalidate>
        ${rows}
        <div class="card-actions"><button type="button" class="secondary btn-sm approve-all">全部通过</button>
          <span class="review-counts" aria-live="polite"></span>
          <button type="submit" class="submit-review" disabled>确认审批</button>
        </div>
      </form></article>`);
    previous = previous.nextElementSibling;
    newForms.push({ form: previous.querySelector(".review"), order });
  }
  newForms.forEach(({ form: f, order }) => {
    const submitBtn = f.querySelector(".submit-review");
    const counts = f.querySelector(".review-counts");
    const itemNodes = [...f.querySelectorAll("[data-item]")];
    const syncSubmitBtn = () => {
      const decisions = itemNodes.map((el) => val("decision", el));
      const approved = decisions.filter((decision) => decision === "approved").length;
      const rejected = decisions.filter((decision) => decision === "rejected").length;
      const decided = approved + rejected;
      counts.textContent = decided ? `通过 ${approved} 项 · 驳回 ${rejected} 项` : "";
      submitBtn.disabled = decided !== itemNodes.length;
      submitBtn.textContent = decided > 0 ? `确认审批 (${decided})` : "确认审批";
    };
    function setDecision(el, value) {
      const normalized = ["approved", "rejected"].includes(value) ? value : "";
      el.querySelector('[name="decision"]').value = normalized;
      const isRejected = normalized === "rejected";
      const reason = el.querySelector('[name="reason"]');
      const box = el.querySelector(".reason-field");
      for (const btn of el.querySelectorAll("[data-pick]")) {
        const selected = btn.dataset.pick === normalized;
        btn.setAttribute("aria-pressed", String(selected));
        btn.classList.toggle("is-approved", selected && !isRejected);
        btn.classList.toggle("is-rejected", selected && isRejected);
        if (btn.dataset.pick === "rejected") btn.setAttribute("aria-expanded", String(isRejected));
      }
      box.classList.toggle("is-open", isRejected);
      box.setAttribute("aria-hidden", String(!isRejected));
      reason.disabled = !isRejected;
      reason.required = isRejected;
      if (!isRejected) {
        reason.value = "";
        reason.removeAttribute("aria-invalid");
        el.querySelector(".reason-error").hidden = true;
      }
      editing = true;
    }
    const persistDraft = () => {
      decisionDrafts.set(order.id, {
        revision: order.revision,
        items: Object.fromEntries(
          itemNodes.map((el) => [
            el.dataset.item,
            {
              status: val("decision", el),
              reason: val("reason", el),
            },
          ]),
        ),
      });
    };
    itemNodes.forEach((el) => {
      const dec = el.querySelector('[name="decision"]');
      const reason = el.querySelector('[name="reason"]');
      const syncFromHidden = () => {
        setDecision(el, dec.value);
        syncSubmitBtn();
      };
      dec.addEventListener("input", syncFromHidden);
      dec.addEventListener("change", syncFromHidden);
      reason.addEventListener("input", () => {
        if (reason.value.trim()) {
          reason.removeAttribute("aria-invalid");
          el.querySelector(".reason-error").hidden = true;
        }
      });
      el.querySelector(".decision-group").onclick = (event) => {
        const button = event.target.closest("[data-pick]");
        if (!button) return;
        setDecision(el, button.dataset.pick);
        persistDraft();
        syncSubmitBtn();
        if (button.dataset.pick === "rejected") reason.focus();
      };
    });
    f.addEventListener("input", persistDraft);
    f.addEventListener("change", persistDraft);
    const cachedDraft = decisionDrafts.get(order.id);
    if (cachedDraft && cachedDraft.revision === order.revision) {
      itemNodes.forEach((el) => {
        const saved = cachedDraft.items?.[el.dataset.item];
        if (!saved) return;
        if (["approved", "rejected"].includes(saved.status))
          setDecision(el, saved.status);
        if (saved.status === "rejected" && saved.reason) {
          const reason = el.querySelector('[name="reason"]');
          reason.value = saved.reason;
          reason.removeAttribute("aria-invalid");
          el.querySelector(".reason-error").hidden = true;
        }
      });
      editing = false;
    } else if (cachedDraft) {
      decisionDrafts.delete(order.id);
    }
    syncSubmitBtn();
    f.querySelector(".approve-all").onclick = () => {
      itemNodes.forEach((el) => setDecision(el, "approved"));
      persistDraft();
      syncSubmitBtn();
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
      let firstMissing;
      decisions.forEach((decision, index) => {
        if (decision.status !== "rejected" || decision.reason) return;
        const item = itemNodes[index];
        const reason = item.querySelector('[name="reason"]');
        reason.setAttribute("aria-invalid", "true");
        item.querySelector(".reason-error").hidden = false;
        firstMissing ??= reason;
      });
      if (firstMissing) {
        firstMissing.focus();
        firstMissing.scrollIntoView?.({ block: "nearest" });
        return;
      }
      const reviewed = decisions.map((d, i) => ({
        ...d,
        name: itemNodes[i].querySelector("b").textContent,
        amount: itemPrice(order.items?.[d.id] || {}),
      }));
      const approvedDecisions = reviewed.filter(
        (d) => d.status === "approved",
      );
      const rejectedCount = reviewed.length - approvedDecisions.length;
      const approvedTotal = approvedDecisions.reduce(
        (sum, d) => sum + d.amount,
        0,
      );
      const summary = `<ul class="review-summary">${reviewed
        .map(
          (d) =>
            `<li><div class="review-line"><strong>${d.status === "approved" ? "通过" : "驳回"}</strong><span class="review-name">${E(d.name)}</span><span class="review-amount">${fmtMoney(d.amount)}</span></div>${d.reason ? `<div class="muted">${E(d.reason)}</div>` : ""}</li>`,
        )
        .join(
          "",
        )}<li class="review-total">通过 ${approvedDecisions.length} 项 · 合计 ${fmtMoney(approvedTotal)}${rejectedCount ? ` · 驳回 ${rejectedCount} 项` : ""}</li></ul>`;
      if (
        !(await modalForm({
          title: "确认整单审批",
          description: decisions.every((d) => d.status === "rejected")
            ? "提交后，这些条目将以已驳回归档，申请人可以查看理由。"
            : "通过的条目将计入课题组账单，提交前请核对审批结果。",
          fields: summary,
          submit: "确认审批",
        }))
      )
        return;
      const cardEl = f.closest("article");
      const resultSummary = counts.textContent;
      f.inert = true;
      handle(
        (async () => {
          try {
            await change(
              (root) => {
                authorize(root, "approver");
                let o = root.orders[f.dataset.o];
                if (!o || o.revision !== +f.dataset.rev)
                  throw Error("申请内容已变化，请重新查看");
                const now = Date.now();
                const day = dayFromTs(now);
                for (const d of decisions) {
                  let x = o.items[d.id];
                  if (x.status !== "pending") throw Error("申请状态已变化");
                  x.status = d.status;
                  x.reviewNote = d.reason;
                  x.reviewedAt = now;
                  x.reviewedBy = session.name;
                  if (d.status === "approved") x.day = day;
                }
                o.revision++;
                log(
                  root,
                  "business",
                  "审批申请",
                  JSON.stringify({
                    单号: o.id,
                    结果: decisions.map((d) => ({
                      条目: o.items[d.id].name,
                      金额: money(itemPrice(o.items[d.id])),
                      结果: statuses[d.status],
                      原因: d.reason,
                    })),
                  }),
                );
              },
              submitBtn,
              { beforeRender: () => collapseCard(cardEl) },
            );
            decisionDrafts.delete(order.id);
            toast(`已完成审批 · ${resultSummary}`);
          } catch (err) {
            if (!/已变化|请重新查看|数据已变化/.test(err.message || ""))
              throw err;
            decisionDrafts.delete(order.id);
            await syncLatestState();
            render();
            toast("审批内容已更新，请重新确认", true);
          } finally {
            f.inert = false;
          }
        })(),
      );
    };
  });
}

async function action(a, oid, iid) {
  const o = state.orders?.[oid],
    x = o?.items?.[iid];
  if (!o) throw Error("申请不存在");
  if (a === "copy") {
    const copied = {
        name: x.name || "",
        spec: x.spec || "",
        quantity: x.quantity || "",
        price: money(itemPrice(x)),
        vendor: x.vendor || "",
        note: x.note || "",
      };
    let append = false;
    if (hasDraftContent()) {
      const sameType = draftType === o.type;
      const choice = await modalForm({
        title: "已有申请草稿",
        description: sameType
          ? `当前草稿有 ${draft.length} 项，可以将此条目追加进去。`
          : "当前草稿与此条目的申请类型不同，替换后原草稿将被覆盖。",
        submit: sameType ? `追加为第 ${draft.length + 1} 项` : "替换草稿",
        readOnly: true,
      });
      if (!choice) return false;
      append = sameType;
    }
    draftType = o.type;
    draft = append ? [...draft, copied] : [copied];
    saveDraft(false);
    goPage("new");
    toast("已复制到申请表单");
    return false;
  }
  if (a === "edit") {
    const isDrug = o.type === "drug";
    const values = await modalForm({
      title: `修改 ${x.name}`,
      fields:
        field("name", isDrug ? "药品名称" : "测试项目", x.name) +
        field("spec", isDrug ? "规格型号" : "测试说明", x.spec) +
        field("quantity", isDrug ? "数量" : "样品数或时长", x.quantity || "", isDrug) +
        moneyField("price", isDrug ? "该项总价（元）" : "测试总费用（元）", money(itemPrice(x)), isDrug ? "填写该项总金额，非单价" : "填写本次测试总费用") +
        field("vendor", isDrug ? "采购平台或公司" : "测试平台或机构", x.vendor) +
        field("note", "补充说明", x.note || "", false),
      submit: "保存修改",
    });
    if (!values) return false;
    const price = cents(values.price);
    const { name, spec, quantity, vendor, note } = values;
    await change((root) => {
      authorize(root, "applicant", oid);
      let y = root.orders[oid].items[iid];
      if (y.status !== "pending" || root.orders[oid].revision !== o.revision)
        throw Error("申请已变化，请重试");
      const oldPrice = itemPrice(y);
      Object.assign(y, {
        name,
        spec,
        quantity,
        vendor,
        note,
        price,
        originalPrice: price,
      });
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
            金额: money(oldPrice),
            平台: x.vendor,
            说明: x.note,
          },
          修改后: {
            名称: name,
            规格: spec,
            数量: quantity,
            金额: money(price),
            平台: vendor,
            说明: note,
          },
        }),
      );
    });
    toast(`已更新 ${name}`);
    return false;
  }
  if (a === "adjustprice") {
    const currentPrice = itemPrice(x);
    const values = await modalForm({
      title: `调整金额 · ${x.name}`,
      description: `当前记录总价为 ${fmtMoney(currentPrice)}。如实际结算总价有出入，可在此修改并留下说明，操作将记入日志。`,
      fields:
        moneyField("price", "实际总价（元）", money(currentPrice), "填写该项实际总金额") +
        '<p class="price-comparison" aria-live="polite"></p>' +
        field("reason", "调整原因", x.priceNote || ""),
      submit: "保存新金额",
      setup(dialog) {
        const input = dialog.querySelector('[name="price"]');
        const comparison = dialog.querySelector(".price-comparison");
        const update = () => {
          try {
            const next = cents(input.value.trim());
            const difference = next - currentPrice;
            const changeText = difference === 0 ? "金额不变" :
              `${difference > 0 ? "增加" : "减少"} ${fmtMoney(Math.abs(difference))}`;
            comparison.textContent = `原金额 ${fmtMoney(currentPrice)} → 新金额 ${fmtMoney(next)}，${changeText}`;
          } catch {
            comparison.textContent = "请输入有效金额，最多两位小数";
          }
        };
        input.addEventListener("input", update);
        update();
      },
    });
    if (!values) return false;
    const nextPrice = cents(values.price),
      reason = values.reason;
    await change((root) => {
      authorize(root, "approver", oid);
      let y = root.orders[oid].items[iid];
      if (!isEffectiveItem(y)) throw Error("仅已通过条目可调整金额");
      const beforePrice = itemPrice(y);
      if (beforePrice !== currentPrice)
        throw Error("金额已变化，请重新查看后修改");
      if (typeof y.originalPrice !== "number") y.originalPrice = beforePrice;
      y.price = nextPrice;
      y.priceNote = reason;
      root.orders[oid].revision++;
      log(
        root,
        "business",
        "调整金额",
        JSON.stringify({
          单号: oid,
          条目: y.name,
          修改前: { 金额: money(beforePrice) },
          修改后: { 金额: money(nextPrice) },
          原因: reason,
        }),
      );
    });
    const button = [...document.querySelectorAll('[data-act="adjustprice"]')]
      .find((element) => element.dataset.o === oid && element.dataset.i === iid);
    const amount = button?.closest('.item')?.querySelector('.item-amount');
    if (amount) {
      amount.classList.add('amount-highlight');
      amount.scrollIntoView?.({ block: 'nearest', behavior: 'auto' });
    }
    toast(`已将 ${x.name} 金额调整为 ${fmtMoney(nextPrice)}`);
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
        JSON.stringify({ 单号: oid, 条目: y.name, 金额: money(itemPrice(y)) }),
      );
    });
    toast(`已撤回 ${x.name}`);
    return false;
  }
  if (a === "cancel") {
    const result = await confirmDialog(
      `取消 ${x.name}？`,
      "取消后该条目不再计入课题组支出统计，记录会保留在历史与日志中。",
      "取消原因",
      "确认取消",
    );
    if (!result) return false;
    const reason = result.reason;
    await change((root) => {
      authorize(root, "approver", oid);
      let y = root.orders[oid].items[iid];
      if (!isEffectiveItem(y)) throw Error("条目状态已变化");
      y.status = "cancelled";
      y.cancelNote = reason;
      y.cancelledAt = Date.now();
      root.orders[oid].revision++;
      log(
        root,
        "business",
        "取消申请",
        JSON.stringify({
          单号: oid,
          条目: y.name,
          金额: money(itemPrice(y)),
          原因: reason,
        }),
      );
    });
    toast(`已取消 ${x.name}`);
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
  const previousBody = $("#stats-body");
  let readingAnchor;
  if (previousBody && window.scrollY > 0) {
    const top = Math.max(0, $("header").getBoundingClientRect().bottom);
    for (const row of previousBody.querySelectorAll("[data-stat-anchor]")) {
      const bounds = row.getBoundingClientRect();
      if (bounds.bottom > top && bounds.top < window.innerHeight) {
        readingAnchor = { key: row.dataset.statAnchor, top: bounds.top };
        break;
      }
    }
  }
  const rows = [];
  for (const o of orders()) {
    for (const [itemId, x] of Object.entries(o.items || {})) {
      if (!isEffectiveItem(x)) continue;
      const day = x.day || dayFromTs(x.reviewedAt || o.createdAt);
      const amount = itemPrice(x);
      rows.push({
        itemId,
        day,
        type: o.type,
        person: o.applicantName,
        name: x.name,
        order: o.id,
        amount,
        originalPrice:
          typeof x.originalPrice === "number" ? x.originalPrice : amount,
        priceNote: x.priceNote || "",
        spec: x.spec || "",
        quantity: x.quantity || "",
        vendor: x.vendor || "未填写",
        reviewedBy: x.reviewedBy || "",
        note: x.note || "",
      });
    }
  }
  let month = window.statMonth ?? today().slice(0, 7),
    type = window.statType || "",
    person = window.statPerson || "";
  let currentFiltered = [];
  if (!previousBody) {
    $("#app").innerHTML =
      `${subHeader("支出统计", '<button class="secondary btn-sm" id="csv">导出 CSV</button>')}<div id="stats-body"></div><p class="download-hint">如微信内无法下载 CSV，请点右上角在浏览器中打开</p>`;
  }
  const body = $("#stats-body");
  const updateStats = (userChangedFilter = true) => {
    const animate = userChangedFilter &&
      !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const previousWidths = new Map();
    if (animate) {
      for (const fill of body.querySelectorAll(".bar-fill")) {
        const trackWidth = fill.parentElement.getBoundingClientRect().width;
        if (trackWidth > 0) {
          const width = 100 * fill.getBoundingClientRect().width / trackWidth;
          previousWidths.set(fill.closest(".bar-row").dataset.statAnchor, width);
        }
      }
    }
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
    const total = currentFiltered.reduce((s, r) => s + r.amount, 0);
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
                const key = JSON.stringify([title, k]);
                const previous = previousWidths.get(key) ?? 0;
                const moving = animate && Math.abs(previous - pct) > 0.1;
                const startWidth = moving ? `;--bar-from:${previous}%` : "";
                return `<div class="bar-row ${clickable && person === k ? "is-selected" : ""}" data-stat-anchor="${E(key)}" ${clickable ? `data-pick-person="${E(k)}"` : ""}><span class="bar-name">${E(k)}</span><div class="bar-track"><div class="bar-fill${moving ? " bar-changing" : ""}" style="width:${pct}%${startWidth}"></div></div><span class="bar-val">${fmtMoney(v)}</span></div>`;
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
    body.innerHTML =
      `<div class="card stats-hero"><div class="month-stepper"><button type="button" class="secondary" id="prev-month" aria-label="${month.length === 4 ? "上一年" : "上个月"}">${icon("back")}</button><button type="button" class="ghost month-label" id="pick-month" aria-label="选择月份">${formatMonthLabel(month)}</button><button type="button" class="secondary" id="next-month" aria-label="${month.length === 4 ? "下一年" : "下个月"}">${icon("arrow")}</button></div><div class="chip-group" style="justify-content:center;margin-bottom:10px"><button type="button" class="pill-btn ${month === today().slice(0, 7) ? "is-active" : ""}" data-quick-month="${today().slice(0, 7)}">本月</button><button type="button" class="pill-btn ${month === today().slice(0, 4) ? "is-active" : ""}" data-quick-month="${today().slice(0, 4)}">本年</button><button type="button" class="pill-btn ${month === "" ? "is-active" : ""}" data-quick-month="">全部</button></div><div class="muted">已通过总支出</div><div class="stats-display">${fmtMoney(total)}</div><div class="stats-sub">共 ${currentFiltered.length} 项记录</div></div><div class="stats-chips"><div class="chip-group"><button type="button" class="pill-btn ${type === "" ? "is-active" : ""}" data-stat-type="">全部</button><button type="button" class="pill-btn ${type === "drug" ? "is-active" : ""}" data-stat-type="drug">药品采购</button><button type="button" class="pill-btn ${type === "test" ? "is-active" : ""}" data-stat-type="test">送外测试</button></div></div>${renderBars((r) => (r.type === "drug" ? "药品采购" : "送外测试"), "按类型")}${renderBars((r) => r.person, "按申请人（点击可筛选）", true)}${renderBars((r) => r.vendor, "按平台 / 机构")}${
        Object.keys(byDay).length
          ? Object.entries(byDay)
              .map(([d, items]) => {
                const sub = items.reduce((s, r) => s + r.amount, 0);
                return `<div class="date-group-title">${E(d)} · 小计 ${fmtMoney(sub)}</div><div class="card">${items
                  .map(
                    (r) =>
                      `<div class="record-line" data-stat-anchor="${E(JSON.stringify(["item", r.order, r.itemId]))}"><div><div style="font-weight:500">${E(r.name)} <span class="muted">· ${E(r.person)}</span></div><div class="muted">${E(r.vendor)} · ${E(r.order)}${r.priceNote ? ` · ${E(r.priceNote)}` : ""}</div></div><span class="record-amt">${fmtMoney(r.amount)}</span></div>`,
                  )
                  .join("")}</div>`;
              })
              .join("")
          : '<div class="empty-state">当前条件下暂无支出记录</div>'
      }`;
    $("#pick-month").onclick = async () => {
      const [year, selectedMonth] = (month || today()).split("-");
      const fields =
        field("year", "年份", year, true, "text", 'inputmode="numeric" maxlength="4"') +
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
  updateStats(false);
  if (readingAnchor) {
    const row = Array.from(body.querySelectorAll("[data-stat-anchor]"))
      .find((element) => element.dataset.statAnchor === readingAnchor.key);
    if (row) {
      const offset = row.getBoundingClientRect().top - readingAnchor.top;
      if (Math.abs(offset) > 1) window.scrollBy?.(0, offset);
    }
  }
  $("#csv").onclick = () => {
    const csvRows = [
      [
        "日期",
        "申请类型",
        "申请人",
        "单号",
        "条目名称",
        "规格或要求",
        "数量",
        "平台或机构",
        "总价（元）",
        "原申报总价（元）",
        "调价说明",
        "审批人",
        "备注",
      ],
      ...currentFiltered.map((r) => [
        r.day,
        r.type === "drug" ? "药品采购" : "送外测试",
        r.person,
        r.order,
        r.name,
        r.spec,
        r.quantity,
        r.vendor,
        money(r.amount),
        money(r.originalPrice),
        r.priceNote,
        r.reviewedBy,
        r.note,
      ]),
    ];
    const csv = csvRows
      .map((row) =>
        row
          .map((v) => {
            let t = String(v);
            if (typeof v === "string" && /^[=+\-@\t\r]/.test(t)) t = "'" + t;
            return '"' + t.replace(/"/g, '""') + '"';
          })
          .join(","),
      )
      .join("\r\n");
    download("\ufeff" + csv, "组内申购对账.csv", "text/csv");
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
  const statusOptions = [
    ["pending", "待审批"],
    ["approved", "已通过"],
    ["rejected", "已驳回"],
    ["withdrawn", "已撤回"],
    ["cancelled", "已取消"],
  ];
  $("#app").innerHTML =
    `${subHeader("全部申请")}<div class="filter-bar"><label><span>状态</span><select id="history-status"><option value="">全部状态</option>${statusOptions
      .map(([key, label]) => `<option value="${key}">${label}</option>`)
      .join(
        "",
      )}</select></label><label><span>类型</span><select id="history-type"><option value="">全部类型</option><option value="drug">药品采购</option><option value="test">送外测试</option></select></label><label class="filter-search"><span>关键词</span><input id="history-query" type="search" placeholder="申请人、条目、平台或单号"></label></div><div id="history-list"></div>`;
  const matchStatus = (x, s) =>
    !s || x.status === s || (s === "approved" && x.status === "done");
  const itemHit = (x, query) =>
    [x.name, x.spec, x.vendor].some((value) =>
      String(value || "").toLowerCase().includes(query),
    );
  const orderHit = (o, query) =>
    [o.id, o.applicantName].some((value) =>
      String(value || "").toLowerCase().includes(query),
    );
  const update = () => {
    const status = $("#history-status").value,
      type = $("#history-type").value,
      query = $("#history-query").value.trim().toLowerCase();
    const cards = [];
    for (const o of list) {
      if (type && o.type !== type) continue;
      const statusItems = Object.values(o.items || {}).filter((x) =>
        matchStatus(x, status),
      );
      // 单号/申请人命中时展示该单符合状态的全部条目；否则只保留条目自身命中的记录。
      const shown = !query
        ? statusItems
        : orderHit(o, query)
          ? statusItems
          : statusItems.filter((x) => itemHit(x, query));
      if (!shown.length) continue;
      cards.push(
        `<article>${orderHeader(o)}${shown
          .map(
            (x) =>
              `<div class="item">${itemDetail(x, true, o.createdAt)}${renderItemActions(x, o, "history")}</div>`,
          )
          .join("")}</article>`,
      );
    }
    $("#history-list").innerHTML =
      cards.join("") || '<div class="empty-state">没有找到符合条件的申请</div>';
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
    sentence = `${E(x.actor)} 提交了${E(obj.类型 || "")}「${E(names[0] || "")}」${names.length > 1 ? ` 等 ${names.length} 项` : ""}${obj.合计 ? `（合计 ¥${E(obj.合计)}）` : ""}`;
  } else if (x.action === "审批申请" && Array.isArray(obj.结果)) {
    const summary = obj.结果
      .map(
        (r) =>
          `${r.条目 || ""} ${r.结果 || ""}${r.原因 ? `（${r.原因}）` : ""}`,
      )
      .join("；");
    sentence = `${E(x.actor)} 审批了申请（${E(summary)}）`;
  } else if (x.action === "调整金额" && obj.条目) {
    sentence = `${E(x.actor)} 调整了「${E(obj.条目)}」金额${obj.原因 ? `（${E(obj.原因)}）` : ""}`;
  } else if (obj.条目 && obj.金额) {
    sentence = `${E(x.actor)} ${E(x.action)}「${E(obj.条目)}」¥${E(obj.金额)}${obj.原因 ? `（${E(obj.原因)}）` : ""}`;
  } else if (obj.条目) {
    sentence = `${E(x.actor)} ${E(x.action)}「${E(obj.条目)}」${obj.原因 ? `（${E(obj.原因)}）` : ""}`;
  } else if (obj.姓名) {
    sentence = `${E(x.actor)} ${E(x.action)} · ${E(obj.姓名)}`;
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
      diff = `<details open><summary>变更详情</summary><div class="log-diff">${diffs.join("")}</div></details>`;
  }
  return { sentence, sub: `${oid}${shortDate(x.at)}`, diff };
}

function logs() {
  const hiddenNames = adminNames();
  const list = Object.values(state.logs || {})
    .filter((x) => role("admin") || (x.kind === "business" &&
      ![...hiddenNames].some((name) => x.actor === name || String(x.detail || "").includes(name))))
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
  let list = Object.entries(state.users || {})
    .filter(([, u]) => !u.roles?.admin)
    .sort(([, a], [, b]) => Number(!!b.active) - Number(!!a.active));
  $("#app").innerHTML =
    `${subHeader("人员管理")}<div class="card"><form id="adduser" class="row" style="align-items:end">${field("name", "新增成员姓名")}<button style="flex:0 0 auto">新增成员</button></form></div>${list
      .map(([uid, u]) => {
        const roleTags = u.roles?.approver
          ? '<span class="badge status-pending">审批人</span>'
          : '<span class="badge">成员</span>';
        return `<article class="person-card ${u.active ? "" : "is-inactive"}"><div class="person-head"><div><b>${E(u.name)}</b> ${u.active ? "" : '<span class="badge status-withdrawn">已停用</span>'}<div class="person-roles">${roleTags}</div></div></div><div class="card-actions"><button class="secondary btn-sm" data-person="roles" data-id="${E(uid)}">分配角色</button><button class="secondary btn-sm" data-person="toggle" data-id="${E(uid)}">${u.active ? "停用" : "启用"}</button>${role("admin") && !u.roles?.admin ? `<button class="secondary btn-sm" data-person="reset" data-id="${E(uid)}">重置口令</button>` : ""}<button class="danger btn-sm" data-person="delete" data-id="${E(uid)}">删除</button></div></article>`;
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
      description: "开启审批人后，该成员可审核申请、查看全部记录、核对支出统计及管理人员。",
      fields: sw("approver", "审批人", "审批申请、核对全组支出与管理人员"),
      submit: "保存角色",
    });
    if (!values) return false;
    const { approver = false } = values;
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
    await change((root) => {
      authorize(root, "approver");
      if (!root.users[uid] || root.users[uid].roles?.admin)
        throw Error("该账号暂不支持修改");
      if (!!root.users[uid].roles?.approver !== !!current.approver)
        throw Error("人员角色已变化，请重新查看后修改");
      root.users[uid].roles = { approver };
      log(
        root,
        "person",
        "调整角色",
        JSON.stringify({
          姓名: u.name,
          修改前: { 审批人: !!current.approver },
          修改后: { 审批人: approver },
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
  if (
    !(await confirmDialog(
      `${verb} ${u.name}？`,
      `确认要${verb}成员 ${u.name} 吗？`,
      "",
      verb,
    ))
  )
    return false;
  await change((root) => {
    authorize(root, "approver");
    let target = root.users[uid];
    if (!target || target.roles?.admin) throw Error("该账号暂不支持修改");
    if (a === "toggle") {
      if (target.active !== u.active) throw Error("账号状态已变化，请重新查看");
      target.active = !target.active;
      target.version++;
      if (!target.active) target.sessions = {};
    }
    if (a === "reset") {
      authorize(root, "admin");
      target.password = "";
      target.version++;
      target.sessions = {};
    }
    if (a === "delete") {
      if (!target) throw Error("人员不存在");
      let used =
        Object.values(root.orders || {}).some((o) => o.applicant === uid) ||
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
        u.sessions = {};
        log(root, "person", "修改口令", session.name);
      }).then(() => {
        signOutLocal("口令已修改，请重新登录");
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
            for (const [uid, u] of Object.entries(restoredData.users)) {
              u.version =
                Math.max(u.version || 0, root.users?.[uid]?.version || 0) + 1;
              u.sessions = {};
            }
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
        signOutLocal("已恢复，请重新登录");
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
  if (expireSessionIfIdle()) return;
  if (session && !active()) {
    const u = user();
    const kicked = !!(
      u &&
      u.active &&
      u.version === session.version &&
      session.token &&
      !u.sessions?.[session.token]
    );
    signOutLocal(
      kicked
        ? "该账号已在其他设备登录，当前会话已下线"
        : "登录已失效，请重新登录",
      true,
    );
    return;
  }
  if (!session) return renderLogin();
  const pageChanged = page !== lastRenderedPage;
  lastRenderedPage = page;
  session.roles = user().roles || {};
  nav();
  $("#app").onclick = null;
  if (page === "more") morePage();
  else if (page === "new") newPage();
  else if (page === "mine") mine();
  else if (page === "approve" && role("approver")) approve();
  else if (page === "history" && role("approver")) history();
  else if (page === "stats" && role("approver")) stats();
  else if (page === "logs" && role("approver")) logs();
  else if (page === "people" && role("approver")) people();
  else if (page === "backup" && role("admin")) backup();
  else if (page === "password") password();
  else {
    page = "new";
    lastRenderedPage = "new";
    if (location.hash !== pageHash("new")) {
      try {
        window.history.replaceState(null, "", pageHash("new"));
      } catch {
        location.hash = pageHash("new");
      }
    }
    newPage();
  }
  if (pageChanged) {
    const appEl = $("#app");
    appEl.classList.remove("page-enter");
    void appEl.offsetWidth;
    appEl.classList.add("page-enter");
  }
}
function refreshListView() {
  const activeElement = document.activeElement;
  const focusedFilter =
    ["history", "logs", "stats", "mine"].includes(page) &&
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
    updateDraftSummary();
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
document.addEventListener("visibilitychange", () => {
  if (!session) return;
  if (document.hidden) touchLocalSession();
  else if (!expireSessionIfIdle()) touchLocalSession();
});
window.addEventListener("pagehide", () => {
  if (session) touchLocalSession();
});
window.addEventListener("focus", () => {
  if (session && !expireSessionIfIdle()) touchLocalSession();
});
window.addEventListener("pageshow", () => {
  if (session && !expireSessionIfIdle()) touchLocalSession();
});
setInterval(() => {
  if (session && !document.hidden) {
    if (!expireSessionIfIdle()) touchLocalSession();
  }
}, 60000);

async function copyOrderId(button) {
  const orderId = button.dataset.copyId;
  try {
    await navigator.clipboard.writeText(orderId);
  } catch {
    if (!button.isConnected || $("#modal").open) return;
    modalForm({
      title: "手动复制单号",
      fields: field("orderId", "可长按复制", orderId, false, "text", "readonly"),
      readOnly: true,
      submit: "完成",
    });
    const input = $('#modal [name="orderId"]');
    input.focus();
    input.select();
    return;
  }
  if (!button.isConnected) return;
  button.classList.add("is-copied");
  button.textContent = "已复制";
  clearTimeout(button._copyTimer);
  button._copyTimer = setTimeout(() => {
    button.classList.remove("is-copied");
    button.textContent = orderId;
  }, 1200);
}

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
    toastEl.classList.remove("is-visible");
    clearTimeout(toastTimer);
    return;
  }
  const copyBtn = e.target.closest("[data-copy-id]");
  if (copyBtn) {
    copyOrderId(copyBtn);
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
      action(b.dataset.act, b.dataset.o, b.dataset.i).then((result) => {
        if (result !== false) toast("已保存");
      }),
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
  if (session && Date.now() - (session.lastActiveAt || 0) > SESSION_IDLE_MS) {
    session = null;
    try {
      localStorage.removeItem("lab-session");
    } catch {}
  }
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
  } catch {}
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
      if (suppressNextOnValue && page === "approve" && active() &&
          (user()?.roles?.admin || user()?.roles?.approver)) {
        pendingRedraw = true;
        return;
      }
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
