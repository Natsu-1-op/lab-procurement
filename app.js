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
  today = () =>
    new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 10);
const requestId = () =>
  `REQ-${today().replace(/-/g, "")}-${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, "0")}`;
const link = (s) => {
  try {
    const u = new URL(s);
    if (u.protocol === "https:" || u.protocol === "http:")
      return `<a href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${esc(s)}</a>`;
  } catch {}
  return esc(s);
};
const E = esc,
  val = (name, root = document) =>
    root.querySelector(`[name="${name}"]`)?.value.trim() || "",
  field = (name, label, value = "", required = true, type = "text") =>
    `<label><span>${label}${required ? " *" : ""}</span><input name="${name}" type="${type}" ${type === "number" ? 'step="0.01" min="0" inputmode="decimal"' : ""} value="${E(value)}" ${required ? "required" : ""}></label>`;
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
  cancelModal = null;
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
const filterMemory = { history: {}, logs: {} };
const uncertainTransactions = new Set();
function goPage(next) {
  if (!PAGES.includes(next)) next = "new";
  if (page === "new" && next !== "new") saveDraft();
  if (next === "buy" && page !== "buy") buyTab = "pending";
  page = next;
  editing = false;
  pendingRedraw = false;
  if (location.hash !== `#${next}`) location.hash = next;
  render();
}
window.addEventListener("hashchange", () => {
  const next = location.hash.slice(1);
  if (next === page) return;
  if (cancelModal) cancelModal();
  if (page === "new") saveDraft();
  page = PAGES.includes(next) ? next : "new";
  if (page === "buy") buyTab = "pending";
  editing = false;
  pendingRedraw = false;
  render();
});
const role = (r) => !!(session?.roles?.admin || session?.roles?.[r]);
function updateNetworkWarning() {
  const warning = $("#network-warning");
  if (!warning) return;
  warning.textContent = timeoutUncertain
    ? "操作超时，结果可能已提交；请先核对后再重试。"
    : "网络未连接，请检查网络。";
  warning.hidden = connectionState !== false && !timeoutUncertain;
}
function toast(s) {
  const el = $("#toast");
  el.textContent = s;
  el.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.style.display = "none"), 4000);
}
// A single dialog is reused for forms and confirmations; closing it never saves.
function modalForm({
  title,
  description = "",
  fields = "",
  submit = "保存",
  danger = false,
}) {
  const dialog = $("#modal");
  if (dialog.open) return Promise.resolve(null);
  dialog.innerHTML = `<form id="modal-form" class="modal-sheet"><div class="sheet-handle"></div><div class="modal-head"><div><h2 id="modal-title">${E(title)}</h2></div><button type="button" class="icon-button" id="modal-close" aria-label="关闭">${icon("close")}</button></div>${description ? `<p class="modal-description">${E(description)}</p>` : ""}<div class="modal-fields">${fields}</div><div class="modal-actions"><button type="button" class="secondary" id="modal-cancel">取消</button><button type="submit" class="${danger ? "danger" : ""}">${E(submit)}</button></div></form>`;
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
      if (!form.reportValidity()) return;
      const result = {};
      for (const control of form.elements) {
        if (!control.name) continue;
        result[control.name] =
          control.type === "checkbox" ? control.checked : control.value.trim();
      }
      if (
        [...form.querySelectorAll("[required]")].some(
          (control) => control.type !== "checkbox" && !control.value.trim(),
        )
      ) {
        toast("请填写必填项");
        return;
      }
      finish(result);
    };
    dialog.showModal();
  });
}
function confirmDialog(title, description, reasonLabel = "") {
  return modalForm({
    title,
    description,
    fields: reasonLabel ? field("reason", reasonLabel) : "",
    submit: "确认",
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
async function change(fn) {
  if (busy) throw Error("操作正在提交，请稍候");
  busy = true;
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
          if (!activeIn(root)) throw Error("登录已失效，请重新登录");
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
    render();
  } finally {
    clearTimeout(timer);
    busy = false;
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
    throw Error("审批管理员权限已失效");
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
  Promise.resolve(p).catch((e) => toast(e.message || String(e)));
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
        loadDraft();
        render();
      });
  }
  if (u.password !== pass) throw Error("姓名或口令不正确");
  session = { id: uid, name: u.name, version: u.version, roles: u.roles || {} };
  saveSession();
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
    `<div class="card"><h2>登录或首次设置口令</h2><p class="muted">选择或输入名单中的姓名。首次使用或重置后，请设置至少 6 位口令并确认。</p><form id="login"><label><span>姓名</span><input name="name" list="names" required><datalist id="names">${users}</datalist></label>${field("password", "口令", "", "true", "password")}<div id="login-confirm" hidden>${field("confirm", "首次设置时确认口令", "", false, "password")}</div><button>继续</button></form></div>`;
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
      toast(err.message);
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
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ""}</svg>`;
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
    clearDraft();
    session = null;
    draft = [{}];
    draftType = "drug";
    page = "new";
    localStorage.removeItem("lab-session");
    location.hash = "new";
    render();
  };
  $("#nav").innerHTML = primary
    .map(
      ([key, title]) =>
        `<button class="nav-link ${key === page || (key === "more" && moreActive) ? "is-active" : ""}" data-page="${key}" ${key === page ? 'aria-current="page"' : ""}><span class="nav-icon">${icon(key)}${(() => {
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
                    .filter((o) => o.buyer === session.id)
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

function itemInputs(i, item = {}) {
  let drug = draftType === "drug";
  return `<article class="draft" data-i="${i}"><h3>条目 ${i + 1}</h3>${field("name", drug ? "药品名称" : "测试名称", item.name)}${field("spec", drug ? "规格（如 500 克/瓶）" : "测试要求", item.spec)}${field("quantity", drug ? "数量" : "样品数量", item.quantity)}${field("vendor", drug ? "供应商/购买链接（可填待定）" : "送测机构（可填待定）", item.vendor || "待定")}${field("note", "补充说明", item.note, false)}${draft.length > 1 ? `<button type="button" class="secondary remove" data-i="${i}">移除此项</button>` : ""}</article>`;
}
function draftKey() {
  return session?.id ? `lab-draft:${session.id}` : null;
}
function clearDraft() {
  const key = draftKey();
  if (key) sessionStorage.removeItem(key);
}
function saveDraft(read = true) {
  const key = draftKey();
  if (!key) return;
  if (read && page === "new" && $("#new")) draft = readDraft(true);
  try {
    sessionStorage.setItem(key, JSON.stringify({ draft, type: draftType }));
  } catch {}
}
function loadDraft() {
  draft = [{}];
  draftType = "drug";
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftKey()) || "null");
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
function newPage() {
  $("#app").innerHTML =
    `<h2>我要申请</h2><div class="segmented" role="group" aria-label="申请类型"><button type="button" data-type="drug" class="${draftType === "drug" ? "is-active" : ""}" aria-pressed="${draftType === "drug"}">药品采购</button><button type="button" data-type="test" class="${draftType === "test" ? "is-active" : ""}" aria-pressed="${draftType === "test"}">送外测试</button></div><form id="new">${draft.map((item, i) => itemInputs(i, item)).join("")}<div class="row"><button type="button" class="secondary" id="add">新增条目</button><button>提交申请</button></div></form>`;
  document.querySelectorAll("[data-type]").forEach((button) => {
    button.onclick = () => {
      draft = readDraft(true);
      draftType = button.dataset.type;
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
    handle(
      change((root) => {
        root.orders ??= {};
        let oid;
        do {
          oid = requestId();
        } while (root.orders[oid]);
        root.orders[oid] = {
          id: oid,
          type: draftType,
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
            类型: draftType === "drug" ? "药品采购" : "送外测试",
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
      }).then(() => {
        draft = [{}];
        clearDraft();
        page = "mine";
        goPage("mine");
        toast("申请已提交");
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
function itemDetail(x, oid) {
  const payments = Object.entries(x.payments || {}),
    refunds = Object.entries(x.refunds || {});
  const paid = payments.reduce((sum, [, p]) => sum + p.amount, 0),
    refund = refunds.reduce((sum, [, p]) => sum + p.amount, 0);
  const recordButtons = (kind, key) =>
    oid
      ? `<span class="record-actions"><button class="secondary" data-act="edit${kind}" data-o="${E(oid)}" data-i="${E(x.id)}" data-record="${E(key)}">修改</button><button class="secondary" data-act="remove${kind}" data-o="${E(oid)}" data-i="${E(x.id)}" data-record="${E(key)}">撤销</button></span>`
      : "";
  return `<div class="item-heading"><b>${E(x.name)}</b><span class="item-heading-right"><span class="badge status-${E(x.status)}">${statuses[x.status] || E(x.status)}</span>${payments.length ? `<span class="item-amount">¥${money(paid - refund)}</span>` : ""}</span></div><div class="item-details"><div>规格/要求：${E(x.spec)}；数量：${E(x.quantity)}</div><div>供应商/机构：${link(x.vendor)}</div>${x.note ? `<div>说明：${E(x.note)}</div>` : ""}${x.reviewNote ? `<div>驳回原因：${E(x.reviewNote)}</div>` : ""}${x.cancelNote ? `<div>取消原因：${E(x.cancelNote)}</div>` : ""}${x.buyNote ? `<div>采购备注：${E(x.buyNote)}</div>` : ""}${x.attachment ? `<div>附件链接：${link(x.attachment)}</div>` : ""}${refunds.length ? `<div class="muted">已退款 ¥${money(refund)}</div>` : ""}${payments.map(([key, p]) => `<div class="record-line"><span>出账 ${E(p.day)} ¥${money(p.amount)}</span>${recordButtons("payment", key)}</div>`).join("")}${refunds.map(([key, p]) => `<div class="record-line"><span>退款 ${E(p.day)} ¥${money(p.amount)} ${E(p.reason)}</span>${recordButtons("refund", key)}</div>`).join("")}</div>`;
}
function orderHeader(o) {
  const counts = {};
  Object.values(o.items || {}).forEach(
    (x) => (counts[x.status] = (counts[x.status] || 0) + 1),
  );
  return `<div class="order-heading"><h3>${o.type === "drug" ? "药品采购" : "送外测试"} · ${E(o.applicantName)}</h3><div class="order-status">${Object.entries(
    counts,
  )
    .map(
      ([s, n]) =>
        `<span class="badge status-${E(s)}">${statuses[s]} ${n} 项</span>`,
    )
    .join(
      "",
    )}</div></div><div class="order-meta">${E(o.id)} · ${date(o.createdAt)}</div>`;
}

function mine() {
  let list = orders().filter((o) => o.applicant === session.id);
  $("#app").innerHTML = `<h2>我的申请</h2>${
    list.length
      ? list
          .map(
            (o) =>
              `<article>${orderHeader(o)}${Object.values(o.items || {})
                .map(
                  (x) =>
                    `<div class="item">${itemDetail(x)}${x.status === "pending" ? `<div class="row"><button class="secondary" data-act="edit" data-o="${E(o.id)}" data-i="${E(x.id)}">修改</button><button class="secondary" data-act="withdraw" data-o="${E(o.id)}" data-i="${E(x.id)}">撤回</button></div>` : ""}${["rejected", "done", "withdrawn", "cancelled"].includes(x.status) ? `<button class="secondary" data-act="copy" data-o="${E(o.id)}" data-i="${E(x.id)}">${x.status === "rejected" ? "复制重提" : "再来一单"}</button>` : ""}</div>`,
                )
                .join("")}${Object.values(o.extras || {})
                .map(
                  (p) =>
                    `<div class="item">附加费用：${E(p.reason)} ¥${money(p.amount)} ${p.revoked ? "（已撤销）" : ""}</div>`,
                )
                .join("")}</article>`,
          )
          .join("")
      : "<p>暂无申请</p>"
  }`;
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
            .map(
              (o) =>
                `<article>${orderHeader(o)}<p class="muted">等待 ${Math.floor((Date.now() - o.createdAt) / 86400000)} 天</p><form class="review" data-o="${E(o.id)}" data-rev="${o.revision}"><button type="button" class="secondary approve-all">全部通过</button>${Object.values(
                  o.items || {},
                )
                  .filter((x) => x.status === "pending")
                  .map(
                    (x) =>
                      `<div class="item" data-item="${E(x.id)}">${itemDetail(x)}<select name="decision" required><option value="">选择审批结果</option><option value="approved">通过</option><option value="rejected">驳回</option></select><div class="reason-field" hidden>${field("reason", "驳回理由（驳回时必填）", "", false)}</div></div>`,
                  )
                  .join(
                    "",
                  )}<label><span>采购人（有通过条目时选择）</span><select name="buyer"><option value="">请选择</option>${Object.entries(
                  state.users || {},
                )
                  .filter(
                    ([, u]) =>
                      u.active &&
                      u.roles?.[o.type === "drug" ? "drugBuyer" : "testBuyer"],
                  )
                  .map(
                    ([i, u]) => `<option value="${E(i)}">${E(u.name)}</option>`,
                  )
                  .join(
                    "",
                  )}</select></label><button>确认整单审批</button></form></article>`,
            )
            .join("")
        : "<p>暂无待审批申请</p>"
    }`;
  document.querySelectorAll(".review").forEach((f) => {
    let select = f.elements.buyer;
    if (select.options.length === 2) select.selectedIndex = 1;
    f.querySelectorAll("[data-item]").forEach((el) => {
      const dec = el.querySelector('[name="decision"]');
      const box = el.querySelector(".reason-field");
      const toggle = () => {
        const isRej = dec.value === "rejected";
        box.hidden = !isRej;
        if (!isRej) el.querySelector('[name="reason"]').value = "";
      };
      dec.addEventListener("change", toggle);
      dec.addEventListener("input", toggle);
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
        return toast("请处理所有待审批条目");
      if (decisions.some((d) => d.status === "rejected" && !d.reason))
        return toast("驳回须填写理由");
      const hasApproved = decisions.some((d) => d.status === "approved");
      const buyer = hasApproved ? val("buyer", f) : "";
      if (hasApproved && !buyer) return toast("请选择采购人");
      const summary =
        decisions
          .map(
            (d) =>
              `${f.querySelector(`[data-item="${d.id}"] b`).textContent}：${statuses[d.status]}${d.reason ? "（" + d.reason + "）" : ""}`,
          )
          .join("\n") +
        (buyer ? "\n采购人：" + (state.users?.[buyer]?.name || "未知") : "");
      if (
        !(await modalForm({
          title: "确认整单审批",
          description: summary + "\n确认后不可更改。",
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
        }).then(() => toast("审批完成")),
      );
    };
  });
}
function reassignButton(o) {
  return role("approver") &&
    Object.values(o.items || {}).some((x) => x.status === "approved")
    ? `<button class="secondary" data-act="reassign" data-o="${E(o.id)}">改派采购人</button>`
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
    `<div class="page-heading"><h2>采购与送测</h2><span class="heading-summary">待处理 ${waiting} 项 · 已完成 ${completed} 项</span></div><div class="segmented" role="group" aria-label="采购状态"><button type="button" data-buy-tab="pending" class="${buyTab === "pending" ? "is-active" : ""}" aria-pressed="${buyTab === "pending"}">待处理</button><button type="button" data-buy-tab="completed" class="${buyTab === "completed" ? "is-active" : ""}" aria-pressed="${buyTab === "completed"}">已完成与已取消</button></div>${
      list.length
        ? list
            .map(
              (o) =>
                `<article>${orderHeader(o)}${reassignButton(o)}${Object.values(
                  o.items || {},
                )
                  .filter((x) => visibleStatuses.includes(x.status))
                  .map(
                    (x) =>
                      `<div class="item">${itemDetail(x, o.id)}${x.status === "approved" ? `<p class="muted">待处理 ${Math.floor((Date.now() - x.reviewedAt) / 86400000)} 天</p><div class="row"><button data-act="payment" data-o="${o.id}" data-i="${x.id}">记录出账</button><button class="secondary" data-act="buyinfo" data-o="${o.id}" data-i="${x.id}">填写采购信息</button><button data-act="done" data-o="${o.id}" data-i="${x.id}">办结</button><button class="danger" data-act="cancel" data-o="${o.id}" data-i="${x.id}">取消采购</button></div>` : x.status === "done" ? `<div class="row"><button class="secondary" data-act="buyinfo" data-o="${o.id}" data-i="${x.id}">修改采购信息</button><button class="secondary" data-act="refund" data-o="${o.id}" data-i="${x.id}">记录退款</button></div>` : ""}</div>`,
                  )
                  .join("")}<div class="item"><b>附加费用</b>${Object.entries(
                  o.extras || {},
                )
                  .map(
                    ([k, p]) =>
                      `<p>${E(p.day)} ${E(p.reason)} ¥${money(p.amount)} ${p.revoked ? "（已撤销）" : `<button class="secondary" data-act="revoke" data-o="${o.id}" data-i="${k}">撤销</button>`}</p>`,
                  )
                  .join(
                    "",
                  )}<button class="secondary" data-act="extra" data-o="${o.id}">添加附加费用</button></div></article>`,
            )
            .join("")
        : "<p>暂无符合条件的采购单</p>"
    }`;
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
    if (!role("approver")) throw Error("审批管理员权限已失效");
    const buyerRole = o.type === "drug" ? "drugBuyer" : "testBuyer";
    const candidates = Object.entries(state.users || {}).filter(
      ([, u]) => u.active && u.roles?.[buyerRole],
    );
    const fields = `<label><span>采购人 *</span><select name="buyer" required><option value="">请选择</option>${candidates.map(([uid, u]) => `<option value="${E(uid)}" ${uid === o.buyer ? "selected" : ""}>${E(u.name)}</option>`).join("")}</select></label>`;
    const values = await modalForm({
      title: "改派采购人",
      description: "该单全部待处理条目将交由新采购人办理。",
      fields,
    });
    if (!values) return false;
    if (values.buyer === o.buyer) return false;
    return change((root) => {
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
      title: "修改申请条目",
      fields:
        field("name", "名称", x.name) +
        field("spec", "规格或测试要求", x.spec) +
        field("quantity", "数量", x.quantity) +
        field("vendor", "供应商或机构", x.vendor) +
        field("note", "补充说明", x.note || "", false),
    });
    if (!values) return false;
    const { name, spec, quantity, vendor, note } = values;
    return change((root) => {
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
  }
  if (a === "withdraw") {
    if (
      !(await confirmDialog("撤回申请", "确定撤回此条目？撤回后将保留记录。"))
    )
      return false;
    return change((root) => {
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
  }
  if (a === "removepayment" || a === "removerefund") {
    const key = a === "removepayment" ? "payments" : "refunds";
    const result = await confirmDialog(
      "撤销记录",
      "撤销后统计将随之调整。",
      "撤销原因",
    );
    if (!result) return false;
    const reason = result.reason;
    return change((root) => {
      authorize(root, "buyer", oid);
      const item = root.orders[oid].items[iid],
        record = item?.[key]?.[rid];
      if (!record) throw Error("记录不存在");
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
  }
  if (a === "editpayment" || a === "editrefund") {
    const key = a === "editpayment" ? "payments" : "refunds",
      old = x?.[key]?.[rid];
    if (!old) throw Error("记录不存在");
    const values = await modalForm({
      title: a === "editpayment" ? "修改出账" : "修改退款",
      fields:
        field("amount", "金额（元）", money(old.amount), true, "number") +
        field("day", "日期", old.day, true, "date") +
        (a === "editrefund" ? field("reason", "退款原因", old.reason) : ""),
    });
    if (!values) return false;
    const amount = cents(values.amount),
      day = validDay(values.day),
      reason = values.reason || "";
    return change((root) => {
      authorize(root, "buyer", oid);
      const order = root.orders[oid],
        item = order?.items?.[iid],
        record = item?.[key]?.[rid];
      if (!record || JSON.stringify(record) !== JSON.stringify(old))
        throw Error("记录已变化，请重新查看后修改");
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
  }
  if (a === "payment" || a === "refund" || a === "extra") {
    const titles = {
      payment: "记录出账",
      refund: "记录退款",
      extra: "添加附加费用",
    };
    const values = await modalForm({
      title: titles[a],
      fields:
        field("amount", "金额（元）", "", true, "number") +
        field(
          "day",
          a === "refund" ? "退款入账日期" : "出账日期",
          today(),
          true,
          "date",
        ) +
        (a === "payment"
          ? ""
          : field("reason", a === "refund" ? "退款原因" : "费用说明")),
    });
    if (!values) return false;
    const amount = cents(values.amount),
      day = validDay(values.day),
      reason = values.reason || "";
    return change((root) => {
      authorize(root, "buyer", oid);
      let order = root.orders[oid],
        item = order.items?.[iid];
      if (a === "extra") {
        order.extras ??= {};
        order.extras[id()] = { amount, day, reason };
      } else if (a === "payment") {
        if (item.status !== "approved") throw Error("条目状态已变化");
        item.payments ??= {};
        item.payments[id()] = { amount, day };
      } else {
        if (item.status !== "done") throw Error("仅已办结条目可记录退款");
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
        item.refunds[id()] = { amount, day, reason };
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
    });
  }
  if (a === "buyinfo") {
    const values = await modalForm({
      title: "采购信息",
      fields:
        field("vendor", "实际供应商或送测机构", x.vendor) +
        field("buyNote", "采购备注", x.buyNote || "", false) +
        field("attachment", "附件链接", x.attachment || "", false),
    });
    if (!values) return false;
    const { vendor, buyNote, attachment } = values;
    const original = {
      vendor: x.vendor,
      buyNote: x.buyNote || "",
      attachment: x.attachment || "",
    };
    return change((root) => {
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
  }
  if (a === "done") {
    if (
      !(await modalForm({
        title: "确认办结",
        description: "确认款项已全部出账，并办结该条目？",
        submit: "确认办结",
      }))
    )
      return false;
    return change((root) => {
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
  }
  if (a === "cancel") {
    const result = await confirmDialog(
      "取消采购",
      "取消后该条目将保留记录。",
      "取消原因",
    );
    if (!result) return false;
    const reason = result.reason;
    return change((root) => {
      authorize(root, "buyer", oid);
      let y = root.orders[oid].items[iid];
      if (y.status !== "approved") throw Error("条目状态已变化");
      if (Object.keys(y.payments || {}).length)
        throw Error("已有出账记录，请先处理账务");
      y.status = "cancelled";
      y.cancelNote = reason;
      log(
        root,
        "business",
        "取消采购",
        JSON.stringify({ 单号: oid, 条目: y.name, 原因: reason }),
      );
    });
  }
  if (a === "revoke") {
    const result = await confirmDialog(
      "撤销附加费用",
      "撤销后将从原出账月份的统计中移除。",
      "撤销原因",
    );
    if (!result) return false;
    const reason = result.reason;
    return change((root) => {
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
  }
}
function stats() {
  let rows = [];
  for (const o of orders().filter(
    (o) => role("approver") || o.buyer === session.id,
  )) {
    for (const x of Object.values(o.items || {})) {
      for (const p of Object.values(x.payments || {}))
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
          buyer: state.users?.[o.buyer]?.name || "",
          note: x.buyNote || "",
        });
      for (const p of Object.values(x.refunds || {}))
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
          buyer: state.users?.[o.buyer]?.name || "",
          note: p.reason || "",
        });
    }
    for (const p of Object.values(o.extras || {}))
      if (!p.revoked)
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
          buyer: state.users?.[o.buyer]?.name || "",
          note: "",
        });
  }
  let month = window.statMonth ?? today().slice(0, 7),
    type = window.statType || "",
    person = window.statPerson || "";
  let currentFiltered = [];
  $("#app").innerHTML =
    `${subHeader("支出统计", '<button class="secondary" id="csv">导出 CSV</button>')}<div class="filter-bar">${field("month", "出账月份", month, false, "month")}<label><span>类型</span><select id="st"><option value="">全部</option><option value="drug" ${type === "drug" ? "selected" : ""}>药品采购</option><option value="test" ${type === "test" ? "selected" : ""}>送外测试</option></select></label><label class="filter-search"><span>申请人</span><input name="person" type="search" value="${E(person)}" placeholder="按申请人筛选"></label></div><p class="download-hint">如微信内无法下载 CSV，请点右上角在浏览器中打开</p><div id="stats-body"></div>`;
  const updateStats = () => {
    month = val("month");
    type = $("#st").value;
    person = val("person");
    window.statMonth = month;
    window.statType = type;
    window.statPerson = person;
    currentFiltered = rows
      .filter(
        (r) =>
          (!month || r.day.startsWith(month)) &&
          (!type || r.type === type) &&
          (!person || r.person.includes(person)),
      )
      .sort((a, b) => b.day.localeCompare(a.day));
    const group = (key, label) => {
      const totals = {};
      for (const r of currentFiltered) {
        const k = key(r);
        totals[k] = (totals[k] || 0) + r.amount;
      }
      return `<div class="card"><b>${label}</b>${
        Object.entries(totals)
          .map(([k, v]) => `<div>${E(k)}：¥${money(v)}</div>`)
          .join("") || '<div class="muted">暂无数据</div>'
      }</div>`;
    };
    $("#stats-body").innerHTML =
      `<div class="summary-bar"><span>净支出 <strong>¥${money(currentFiltered.reduce((sum, r) => sum + r.amount, 0))}</strong></span><span>${currentFiltered.length} 笔记录</span></div><div class="row">${group((r) => (r.type === "drug" ? "药品采购" : "送外测试"), "按类型汇总")}${group((r) => r.person, "按申请人汇总")}</div><h3>收支明细</h3>${currentFiltered.map((r) => `<div class="card">${E(r.day)} · ${E(r.kind)} · ${r.type === "drug" ? "药品" : "送测"} · ${E(r.person)} · ${E(r.name)} <b>¥${money(r.amount)}</b><div class="muted">单号：${E(r.order)} ${E(r.note)}</div></div>`).join("") || '<div class="empty-state">暂无记录</div>'}`;
  };
  ['[name="month"]', "#st", '[name="person"]'].forEach((selector) => {
    $(selector).addEventListener("input", updateStats);
    $(selector).addEventListener("change", updateStats);
  });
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
        r.amount / 100,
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
        .map(
          (o) =>
            `<article>${orderHeader(o)}<p class="muted">采购人：${E(state.users?.[o.buyer]?.name || "未指派")}</p>${reassignButton(o)}${Object.values(
              o.items || {},
            )
              .map((x) => `<div class="item">${itemDetail(x)}</div>`)
              .join("")}${Object.values(o.extras || {})
              .map(
                (p) =>
                  `<div class="item">附加费用：${E(p.reason)} ¥${money(p.amount)} ${p.revoked ? "（已撤销）" : ""}</div>`,
              )
              .join("")}</article>`,
        )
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
function logs() {
  const list = Object.values(state.logs || {})
    .filter((x) => role("admin") || x.kind === "business")
    .sort((a, b) => b.at - a.at);
  $("#app").innerHTML =
    `${subHeader("操作日志", role("admin") ? '<button id="clear-logs" class="danger">清除日志</button>' : "")}<div class="filter-bar"><label><span>日志类型</span><select id="log-type"><option value="">全部类型</option><option value="business">业务操作</option>${role("admin") ? '<option value="person">人员管理</option>' : ""}</select></label><label class="filter-search"><span>关键词</span><input id="log-query" type="search" placeholder="操作人、内容或单号"></label></div><div id="log-list"></div>`;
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
    $("#log-list").innerHTML =
      filtered
        .map(
          (x) =>
            `<article class="log-card"><div class="log-heading"><strong>${E(x.action)}</strong><span class="badge ${x.kind === "person" ? "status-pending" : "status-approved"}">${x.kind === "person" ? "人员" : "业务"}</span></div><div class="muted">${E(x.actor)} · ${date(x.at)}</div><pre>${E(x.detail)}</pre></article>`,
        )
        .join("") || '<div class="empty-state">没有找到符合条件的日志</div>';
  };
  $("#log-type").value = filterMemory.logs.type || "";
  $("#log-query").value = filterMemory.logs.query || "";
  ["#log-type", "#log-query"].forEach((selector) => {
    $(selector).addEventListener("input", update);
    $(selector).addEventListener("change", update);
  });
  if (role("admin")) {
    $("#clear-logs").onclick = () =>
      handle(
        (async () => {
          const confirmed = await confirmDialog(
            "清除全部日志",
            "将清除所有业务和人员日志，筛选条件不影响清除范围。清除操作本身会保留记录。",
          );
          if (!confirmed) return;
          await change((root) => {
            authorize(root, "admin");
            const count = Object.keys(root.logs || {}).length;
            root.logs = {};
            log(root, "person", "清除日志", `清除了 ${count} 条日志`);
          });
          toast("日志已清除，操作已记录");
        })(),
      );
  }
  update();
}

function people() {
  let list = Object.entries(state.users || {});
  $("#app").innerHTML =
    `${subHeader("人员管理")}<form id="adduser">${field("name", "新增人员姓名")}<button>新增人员</button></form>${list
      .map(
        ([uid, u]) =>
          `<article><b>${E(u.name)}</b> ${u.active ? "" : "（已停用）"}<div class="row"><button class="secondary" data-person="toggle" data-id="${E(uid)}">${u.active ? "停用" : "启用"}</button><button class="secondary" data-person="roles" data-id="${E(uid)}">分配角色</button>${role("admin") && !u.roles?.admin ? `<button class="secondary" data-person="reset" data-id="${E(uid)}">重置口令</button>` : ""}<button class="danger" data-person="delete" data-id="${E(uid)}">删除</button></div><p class="muted">${
            [
              ["approver", "审批管理员"],
              ["drugBuyer", "药品采购人"],
              ["testBuyer", "送测采购人"],
            ]
              .filter(([r]) => u.roles?.[r])
              .map(([, t]) => t)
              .join("、") || "成员"
          }</p></article>`,
      )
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
      }).then(() => toast("已新增")),
    );
  };
}
async function personAction(a, uid) {
  const u = state.users?.[uid];
  if (!u || u.roles?.admin) throw Error("该账号暂不支持修改");
  if (a === "roles") {
    let current = u.roles || {};
    const checkbox = (name, label) =>
      `<label class="check-option"><input type="checkbox" name="${name}" ${current[name] ? "checked" : ""}><span>${label}</span></label>`;
    const values = await modalForm({
      title: `分配角色 · ${u.name}`,
      description: "成员可以拥有多个角色，权限会叠加。",
      fields:
        checkbox("approver", "审批管理员") +
        checkbox("drugBuyer", "药品采购人") +
        checkbox("testBuyer", "送测采购人"),
    });
    if (!values) return false;
    const { approver = false, drugBuyer = false, testBuyer = false } = values;
    if (
      uid === session.id &&
      !approver &&
      !(await confirmDialog(
        "移除自己的审批权限",
        "保存后你将无法再审批或管理人员。",
      ))
    )
      return false;
    return change((root) => {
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
            审批管理员: !!current.approver,
            药品采购人: !!current.drugBuyer,
            送测采购人: !!current.testBuyer,
          },
          修改后: {
            审批管理员: approver,
            药品采购人: drugBuyer,
            送测采购人: testBuyer,
          },
        }),
      );
    });
  }
  const verb = {
    toggle: u.active ? "停用" : "启用",
    reset: "重置口令",
    delete: "删除",
  }[a];
  if (!(await confirmDialog(`${verb}人员`, `确认${verb} ${u.name}？`)))
    return false;
  return change((root) => {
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
}
function password() {
  $("#app").innerHTML =
    `${subHeader("修改口令")}<div class="card"><form id="pass">${field("old", "当前口令", "", true, "password")}${field("new", "新口令（至少 6 位）", "", true, "password")}${field("confirm", "确认新口令", "", true, "password")}<button>保存</button></form></div>`;
  $("#pass").onsubmit = (e) => {
    e.preventDefault();
    let old = val("old"),
      next = val("new");
    if (next.length < 6 || next !== val("confirm"))
      return toast("新口令至少 6 位且两次输入一致");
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
    `${subHeader("备份与恢复")}<div class="card"><h3>数据备份</h3><p class="muted">备份包含全部申请、日志和明文口令，请妥善保管。</p><button id="export">导出完整备份</button><p class="download-hint">如微信内无法下载，请点右上角在浏览器中打开</p></div><div class="card"><h3>从备份恢复</h3><label><span>选择备份 JSON 文件</span><input type="file" id="restore" accept="application/json,.json"></label><button id="restorebtn" class="danger">恢复备份</button></div><div class="card"><h3>测试期一键重置</h3><p class="muted">一键清空所有测试申请单与操作日志（仅你本人可见此入口）。</p><label class="check-option"><input type="checkbox" id="reset-users"><span>同时删除除自己外的其他测试人员</span></label><div class="row" style="margin-top:12px"><button id="resetbtn" class="danger">一键重置数据</button></div></div>`;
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
            "恢复备份",
            `备份时间：${data.exportedAt}\n人员 ${Object.keys(data.data.users).length} 人，申请 ${Object.keys(data.data.orders || {}).length} 单。恢复将覆盖当前全部数据。`,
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
            "确认恢复",
            "请确认恢复前备份已下载并保存。继续覆盖当前数据？",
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
    toast("登录已失效，请重新登录");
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
    if (location.hash !== "#new") window.history.replaceState(null, "", "#new");
    newPage();
  }
}
function refreshListView() {
  const activeElement = document.activeElement;
  const focusedFilter =
    ["history", "logs", "stats"].includes(page) &&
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
  if (page === "new") {
    editing = true;
    saveDraft();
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
        if (page === "new") saveDraft();
        render();
      }
    }
  }, 0);
});
document.addEventListener("click", (e) => {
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
  const initialPage = location.hash.slice(1);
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
      $("#app").innerHTML = "<p>网络连接较慢，请检查网络或刷新重试。</p>";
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
        nav();
      } else {
        pendingRedraw = false;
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
